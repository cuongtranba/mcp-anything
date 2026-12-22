import { McpaError } from "../errors.ts";
import { connectCdp, replaceCookies } from "./cdp.ts";
import { findChrome } from "./chrome.ts";
import type { CdpCookie } from "./state-file.ts";

export interface LaunchOptions {
  headed?: boolean;
  /** Encrypted state file to load at launch. */
  state?: string;
  userAgent?: string;
  args?: string[];
}

export interface DriverOptions {
  /** Isolated agent-browser config file owned by mcp-anything. */
  configPath: string;
  /** State encryption key; must be present when the daemon launches. */
  key: string;
  /** agent-browser namespace that isolates daemons and restore state. */
  namespace?: string;
  bin?: string;
  idleTimeoutMs?: number;
  /** Working directory for agent-browser, so a project-level agent-browser.json is never picked up. */
  cwd: string;
}

/** One browser command, as seen by an observer (no launch flags). */
export interface CommandEvent {
  args: string[];
  ms: number;
  ok: boolean;
  error?: string;
}

export interface CmdOptions {
  timeoutMs?: number;
  stdin?: string;
  /** false: fail when the session's browser had closed, instead of running the command in a new one. */
  relaunch?: boolean;
}

/**
 * What drives a browser session. ChromeBrowser runs the tools; AgentBrowser runs the builder's
 * probe, which needs its network recording and snapshots. A command is the same words for both.
 */
export interface BrowserDriver {
  /** Options for the session's next browser start. */
  setLaunch(session: string, launch: LaunchOptions): void;
  hasLaunch(session: string): boolean;
  /** See every command sent to a session until the returned function is called. */
  observe(session: string, fn: (e: CommandEvent) => void): () => void;
  cmd<T = Record<string, unknown>>(session: string, args: string[], o?: CmdOptions): Promise<T>;
  /** Evaluate a JavaScript expression in the page (async values are awaited). */
  evaluate<T = unknown>(session: string, expression: string, o?: CmdOptions): Promise<T>;
  url(session: string): Promise<string>;
  /** Replace the session's cookies with the given ones. */
  setCookies(session: string, cookies: CdpCookie[]): Promise<void>;
  close(session: string): Promise<void>;
}

/** The env every agent-browser spawn gets: inherited AGENT_BROWSER_* settings are dropped. */
function isolatedEnv(o: DriverOptions): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("AGENT_BROWSER_")) env[k] = v;
  }
  env.AGENT_BROWSER_CONFIG = o.configPath;
  env.AGENT_BROWSER_NAMESPACE = o.namespace ?? "mcp-anything";
  env.AGENT_BROWSER_ENCRYPTION_KEY = o.key;
  env.AGENT_BROWSER_IDLE_TIMEOUT_MS = String(o.idleTimeoutMs ?? 15 * 60_000);
  return env;
}

function launchFlags(l: LaunchOptions): string[] {
  const f: string[] = [];
  // The Chrome the tools run in, so what a probe sees is what a tool gets. A flag, not
  // AGENT_BROWSER_EXECUTABLE_PATH: with that set, agent-browser takes every later command for a
  // different launch and restarts the browser without its saved login.
  const chrome = findChrome();
  if (chrome) f.push("--executable-path", chrome);
  if (l.headed) f.push("--headed");
  if (l.state) f.push("--state", l.state);
  if (l.userAgent) f.push("--user-agent", l.userAgent);
  if (l.args?.length) f.push("--args", l.args.join(","));
  return f;
}

/**
 * The only code that runs agent-browser. Launch flags are repeated on every command of a
 * session because agent-browser relaunches the browser when a command's launch flags differ.
 */
export class AgentBrowser implements BrowserDriver {
  private readonly launches = new Map<string, { flags: string[]; launched: boolean }>();
  private readonly observers = new Map<string, (e: CommandEvent) => void>();
  private readonly env: Record<string, string>;

  constructor(private readonly opts: DriverOptions) {
    this.env = isolatedEnv(opts);
  }

  /** Launch options take effect on the session's next command only (when the browser starts). */
  setLaunch(session: string, launch: LaunchOptions): void {
    this.launches.set(session, { flags: launchFlags(launch), launched: false });
  }

  hasLaunch(session: string): boolean {
    return this.launches.has(session);
  }

  /** See every command sent to a session until the returned function is called. */
  observe(session: string, fn: (e: CommandEvent) => void): () => void {
    this.observers.set(session, fn);
    return () => {
      if (this.observers.get(session) === fn) this.observers.delete(session);
    };
  }

  async cmd<T = Record<string, unknown>>(
    session: string,
    args: string[],
    o: CmdOptions = {},
  ): Promise<T> {
    const observer = this.observers.get(session);
    if (!observer) return this.run<T>(session, args, o);
    const start = Date.now();
    try {
      const data = await this.run<T>(session, args, o);
      observer({ args, ms: Date.now() - start, ok: true });
      return data;
    } catch (e) {
      observer({
        args,
        ms: Date.now() - start,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  }

  /**
   * Run one command and return its JSON `data`. Launch flags go only on the first command:
   * repeating --state resets the page, and different flags relaunch the browser. If the daemon
   * restarted on its own (idle timeout), the session is relaunched with its flags.
   */
  private async run<T>(session: string, args: string[], o: CmdOptions): Promise<T> {
    const launch = this.launches.get(session);
    const sendFlags = launch !== undefined && !launch.launched;
    const data = await this.spawn<T & { lifecycle?: { launched?: boolean } }>(
      session,
      [...(sendFlags ? launch.flags : []), ...args],
      args[0] ?? "",
      o,
    );
    if (o.relaunch === false && data.lifecycle?.launched) {
      await this.spawn(session, ["close"], "close", { timeoutMs: 20_000 }).catch(() => undefined);
      if (launch) launch.launched = false;
      throw new McpaError("BROWSER_ERROR", `the browser of session ${session} had closed`);
    }
    if (
      launch &&
      !sendFlags &&
      launch.flags.length &&
      data.lifecycle?.launched &&
      args[0] !== "close"
    ) {
      await this.spawn(session, ["close"], "close", { timeoutMs: 20_000 }).catch(() => undefined);
      launch.launched = false;
      return this.run<T>(session, args, o);
    }
    if (launch) launch.launched = true;
    return data;
  }

  /**
   * A connect failure means the command never reached the daemon (for example while a closed
   * session's daemon is still shutting down), so retrying it cannot repeat an action. The same
   * holds when agent-browser reports a daemon that started concurrently and asks for a retry, or
   * one that exited during startup.
   */
  private async spawn<T>(session: string, args: string[], name: string, o: CmdOptions): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.spawnOnce<T>(session, args, name, o);
      } catch (e) {
        if (
          attempt >= 4 ||
          !(e instanceof McpaError) ||
          !/Failed to connect|Connection refused|started concurrently|exited during startup/i.test(
            e.message,
          )
        )
          throw e;
        await Bun.sleep(250 * (attempt + 1));
      }
    }
  }

  private async spawnOnce<T>(
    session: string,
    args: string[],
    name: string,
    o: CmdOptions,
  ): Promise<T> {
    const bin = Bun.which(this.opts.bin ?? "agent-browser");
    if (!bin)
      throw new McpaError(
        "BROWSER_ERROR",
        "agent-browser not found: building or repairing a site needs it (npm i -g agent-browser); finished tools do not",
      );
    const proc = Bun.spawn([bin, "--json", ...args], {
      cwd: this.opts.cwd,
      env: { ...this.env, AGENT_BROWSER_SESSION: session },
      stdin: o.stdin !== undefined ? new Blob([o.stdin]) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const timeoutMs = o.timeoutMs ?? 60_000;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, timeoutMs);
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;
    clearTimeout(timer);
    if (timedOut)
      throw new McpaError("BROWSER_ERROR", `agent-browser ${name} timed out after ${timeoutMs} ms`);
    const line = out
      .split("\n")
      .reverse()
      .find((l) => l.trim().startsWith("{"));
    if (!line) {
      throw new McpaError(
        "BROWSER_ERROR",
        `agent-browser ${name} gave no JSON output: ${(err || out).trim().slice(0, 300)}`,
      );
    }
    const res = JSON.parse(line) as { success: boolean; data?: T; error?: string | null };
    if (!res.success)
      throw new McpaError("BROWSER_ERROR", `agent-browser ${name}: ${res.error ?? "failed"}`);
    return (res.data ?? {}) as T;
  }

  /** Evaluate a JavaScript expression in the page (async values are awaited). */
  async evaluate<T = unknown>(session: string, expression: string, o: CmdOptions = {}): Promise<T> {
    const b64 = Buffer.from(expression, "utf8").toString("base64");
    const data = await this.cmd<{ result: T }>(session, ["eval", "-b", b64], o);
    return data.result;
  }

  async url(session: string): Promise<string> {
    return (await this.cmd<{ url: string }>(session, ["get", "url"])).url;
  }

  /** Through the session browser's own CDP endpoint, so no cookie value is on a command line. */
  async setCookies(session: string, cookies: CdpCookie[]): Promise<void> {
    const { cdpUrl } = await this.cmd<{ cdpUrl?: string }>(session, ["get", "cdp-url"]);
    if (!cdpUrl) throw new McpaError("BROWSER_ERROR", "agent-browser did not report a CDP URL");
    const cdp = await connectCdp(cdpUrl);
    try {
      await replaceCookies(cdp, cookies);
    } finally {
      cdp.close();
    }
  }

  async close(session: string): Promise<void> {
    try {
      await this.cmd(session, ["close"], { timeoutMs: 20_000 });
    } catch {
      // already closed
    }
    this.launches.delete(session);
  }

  async version(): Promise<string> {
    const proc = Bun.spawn([this.opts.bin ?? "agent-browser", "--version"], {
      cwd: this.opts.cwd,
      env: this.env,
      stdout: "pipe",
    });
    const text = await new Response(proc.stdout).text();
    await proc.exited;
    return text.trim().replace(/^agent-browser\s+/, "");
  }
}
