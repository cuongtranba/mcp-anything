import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { McpaError } from "../errors.ts";
import { type Cdp, pipeCdp } from "./cdp.ts";

const MAC_APPS = ["Google Chrome", "Chromium", "Google Chrome Canary", "Brave Browser"];
const LINUX_COMMANDS = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "brave-browser",
];
const WINDOWS_PATHS = [
  "Google\\Chrome\\Application\\chrome.exe",
  "Chromium\\Application\\chrome.exe",
  "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
];

export const NO_CHROME =
  "no Chrome found: install Google Chrome, or set MCPA_CHROME_BIN to a Chromium-based browser's executable";

/** The browsers `agent-browser install` downloaded, newest first. */
function downloadedChromes(): string[] {
  const root = join(homedir(), ".agent-browser", "browsers");
  const inner: Record<string, string[]> = {
    darwin: ["Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"],
    win32: ["chrome.exe"],
    linux: ["chrome"],
  };
  const names = existsSync(root) ? readdirSync(root) : [];
  return names
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .flatMap((v) =>
      (inner[process.platform] ?? []).flatMap((exe) => [
        join(root, v, exe),
        join(root, v, `chrome-${process.platform === "win32" ? "win64" : "linux64"}`, exe),
      ]),
    );
}

/**
 * The browser tools run in: MCPA_CHROME_BIN, else the user's installed Chrome or another
 * Chromium-based browser, else the one agent-browser downloaded. Only the program is shared with
 * the user's own browser: it always runs on a new, empty profile.
 */
export function findChrome(): string | undefined {
  if (process.env.MCPA_CHROME_BIN) return process.env.MCPA_CHROME_BIN;
  let installed: string[];
  if (process.platform === "darwin")
    installed = MAC_APPS.flatMap((n) =>
      ["/Applications", join(homedir(), "Applications")].map((dir) =>
        join(dir, `${n}.app`, "Contents", "MacOS", n),
      ),
    );
  else if (process.platform === "win32")
    installed = [
      process.env.PROGRAMFILES,
      process.env["PROGRAMFILES(X86)"],
      process.env.LOCALAPPDATA,
    ].flatMap((dir) => (dir ? WINDOWS_PATHS.map((p) => join(dir, p)) : []));
  else installed = LINUX_COMMANDS.map((c) => Bun.which(c)).filter((p) => p !== null);
  return [...installed, ...downloadedChromes()].find((p) => existsSync(p));
}

/** Containers, CI and root have no working Chrome sandbox and a /dev/shm that is too small. */
function contained(): boolean {
  if (process.env.CI !== undefined) return true;
  if (process.platform === "win32") return false;
  if (process.getuid?.() === 0) return true;
  if (existsSync("/.dockerenv") || existsSync("/run/.containerenv")) return true;
  try {
    return /docker|kubepods|lxc/.test(readFileSync("/proc/1/cgroup", "utf8"));
  } catch {
    return false;
  }
}

function chromeArgs(o: { headed: boolean; args: string[]; profile: string }): string[] {
  return [
    "--remote-debugging-pipe",
    `--user-data-dir=${o.profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-backgrounding-occluded-windows",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-hang-monitor",
    "--disable-popup-blocking",
    "--disable-prompt-on-repost",
    "--disable-sync",
    // The clone: on macOS, Google Chrome copies its own app at every start and removes the copy at
    // exit, which is slow and fails when several start at once.
    "--disable-features=Translate,MacAppCodeSignClone",
    "--metrics-recording-only",
    "--password-store=basic",
    "--use-mock-keychain",
    ...(o.headed
      ? []
      : [
          "--headless=new",
          "--hide-scrollbars",
          "--enable-unsafe-swiftshader",
          "--window-size=1280,720",
        ]),
    ...(contained() ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
    ...o.args,
    "about:blank",
  ];
}

const PROFILE_PREFIX = "mcpa-chrome-";
const START_TIMEOUT_MS = 30_000;

/** Running Chromes, so a process that exits without closing them leaves no profile behind. */
const running = new Set<() => void>();
let exitHook = false;
let swept: Promise<void> | undefined;

function onProcessExit(kill: () => void): void {
  running.add(kill);
  if (exitHook) return;
  exitHook = true;
  process.on("exit", () => {
    for (const k of running) k();
  });
}

/** Remove the profiles of mcp-anything processes that were killed: they hold live cookies. */
function sweepProfiles(): Promise<void> {
  swept ??= (async () => {
    for (const name of await readdir(tmpdir()).catch(() => [] as string[])) {
      const pid = Number(new RegExp(`^${PROFILE_PREFIX}(\\d+)-`).exec(name)?.[1]);
      if (!pid || pid === process.pid) continue;
      try {
        process.kill(pid, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ESRCH")
          await rm(join(tmpdir(), name), { recursive: true, force: true }).catch(() => undefined);
      }
    }
  })();
  return swept;
}

export interface ChromeProcess {
  cdp: Cdp;
  /** e.g. "159.0.8154.113" */
  version: string;
  userAgent: string;
  /** Settles when Chrome is gone and its profile is removed. */
  exited: Promise<void>;
  close(): Promise<void>;
}

/**
 * Start a Chrome of our own on a new, empty profile and connect to it through a pipe. No debugging
 * port is opened, so no other program can reach the logged-in browser, and Chrome stops by itself
 * when this process dies because its end of the pipe closes.
 */
export async function launchChrome(o: {
  bin?: string;
  headed?: boolean;
  args?: string[];
}): Promise<ChromeProcess> {
  const bin = o.bin ?? findChrome();
  if (!bin) throw new McpaError("BROWSER_ERROR", NO_CHROME);
  await sweepProfiles();
  // Created 0700; the pid in the name is what sweepProfiles checks.
  const profile = await mkdtemp(join(tmpdir(), `${PROFILE_PREFIX}${process.pid}-`));
  const proc = spawn(bin, chromeArgs({ headed: o.headed === true, args: o.args ?? [], profile }), {
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
    // Ctrl-C in a terminal goes to the whole process group; the login is saved before Chrome ends.
    detached: process.platform !== "win32",
  });
  const cdp = pipeCdp(proc.stdio[3] as Writable, proc.stdio[4] as Readable);
  let stderr = "";
  proc.stdio[2]?.on("data", (d: Buffer) => {
    stderr = `${stderr}${d}`.slice(-4000);
  });
  const kill = () => {
    proc.kill("SIGKILL");
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  };
  onProcessExit(kill);
  const exited = new Promise<void>((resolve) => {
    const over = (reason: string) => {
      cdp.fail(reason);
      running.delete(kill);
      rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        .catch(() => undefined)
        .then(() => resolve());
    };
    proc.once("exit", (_code, signal) => over(`the browser closed${signal ? ` (${signal})` : ""}`));
    proc.once("error", (e) => over(`cannot run ${bin}: ${e.message}`));
  });
  const close = async (): Promise<void> => {
    // Browser.close lets Chrome end its own child processes; the kill is for one that hangs.
    void cdp.send("Browser.close").catch(() => undefined);
    const timer = setTimeout(() => proc.kill("SIGKILL"), 5000);
    await exited;
    clearTimeout(timer);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const v = await Promise.race([
      cdp.send<{ product: string; userAgent: string }>("Browser.getVersion"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer within 30 s")), START_TIMEOUT_MS);
      }),
    ]);
    return {
      cdp,
      version: v.product.replace(/^\D*/, ""),
      userAgent: v.userAgent,
      exited,
      close,
    };
  } catch (e) {
    proc.kill("SIGKILL");
    await exited;
    const why = stderr
      .split("\n")
      .filter((l) => /error|fatal|cannot|sandbox/i.test(l))
      .slice(-2)
      .join("; ");
    throw new McpaError(
      "BROWSER_ERROR",
      `Chrome did not start (${why || (e instanceof Error ? e.message : String(e))})`,
    );
  } finally {
    clearTimeout(timer);
  }
}
