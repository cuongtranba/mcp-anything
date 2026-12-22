import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { getStateKey } from "./auth/keys.ts";
import { findChrome, NO_CHROME } from "./browser/chrome.ts";
import { ChromeBrowser } from "./browser/chrome-driver.ts";
import { ManifestStore } from "./manifest/store.ts";
import { namespaceFor, type Paths } from "./paths.ts";

export const MIN_AGENT_BROWSER = "0.37.0";
export const MIN_BUN = "1.5.0";

export interface Check {
  level: "ok" | "warn" | "fail";
  name: string;
  detail: string;
}

function older(v: string, min: string): boolean {
  const a = v.split(".").map((x) => Number.parseInt(x, 10) || 0);
  const b = min.split(".").map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

async function agentBrowserVersion(bin: string): Promise<string | undefined> {
  try {
    const p = Bun.spawn([bin, "--version"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const out = await new Response(p.stdout).text();
    if ((await p.exited) !== 0) return undefined;
    return /(\d+\.\d+\.\d+)/.exec(out)?.[1];
  } catch {
    return undefined;
  }
}

/** Environment checks; any "fail" means mcp-anything cannot run safely. */
export async function runDoctor(
  paths: Paths,
  bin = "agent-browser",
  siteDir?: string,
): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (level: Check["level"], name: string, detail: string) =>
    checks.push({ level, name, detail });

  add(
    older(Bun.version, MIN_BUN) ? "fail" : "ok",
    "bun",
    `Bun ${Bun.version} (need ${MIN_BUN} or newer)`,
  );

  // Only the builder's probe runs on agent-browser. A site package is finished without it.
  const abv = await agentBrowserVersion(bin);
  const toBuild = siteDir ? "; only needed to build or repair a site" : "";
  if (!abv)
    add(
      siteDir ? "ok" : "fail",
      "agent-browser",
      siteDir
        ? `not installed${toBuild}: npm i -g agent-browser`
        : "agent-browser not found: npm i -g agent-browser",
    );
  else if (older(abv, MIN_AGENT_BROWSER))
    add(
      siteDir ? "warn" : "fail",
      "agent-browser",
      `agent-browser ${abv} is older than ${MIN_AGENT_BROWSER}${toBuild}: npm i -g agent-browser@latest`,
    );
  else add("ok", "agent-browser", `agent-browser ${abv}`);

  let key: string | undefined;
  try {
    const k = await getStateKey();
    key = k.key;
    add(
      k.source === "keychain" ? "ok" : "warn",
      "key",
      k.source === "keychain"
        ? "state key in the OS keychain"
        : "state key from MCPA_STATE_KEY (not the OS keychain)",
    );
  } catch (e) {
    add("fail", "key", e instanceof Error ? e.message : String(e));
  }

  const plaintext = (await readdir(paths.state).catch(() => [] as string[])).filter(
    (f) => !f.endsWith(".enc"),
  );
  for (const f of plaintext)
    add(
      "fail",
      "state",
      `plaintext browser state ${join(paths.state, f)}: delete it, then log in to that site again`,
    );
  if (!plaintext.length) add("ok", "state", "saved sessions are encrypted");

  const mode = (await stat(paths.home)).mode & 0o777;
  add(
    mode & 0o077 ? "warn" : "ok",
    "home",
    `${paths.home} mode ${mode.toString(8)}${mode & 0o077 ? ": run chmod 700" : ""}`,
  );

  const notes = ["every browser runs on a new, empty profile"];
  if (abv) {
    notes.push(
      `own agent-browser config ${paths.agentBrowserConfig}, namespace ${namespaceFor(paths.home)}`,
    );
    if (await Bun.file(join(homedir(), ".agent-browser", "config.json")).exists())
      notes.push("~/.agent-browser/config.json is ignored");
    const inherited = Object.keys(process.env).filter((k) => k.startsWith("AGENT_BROWSER_"));
    if (inherited.length) notes.push(`ignored: ${inherited.join(", ")}`);
  }
  add("ok", "isolation", notes.join("; "));

  const chrome = findChrome();
  if (!chrome) add("fail", "chrome", NO_CHROME);
  else {
    const b = new ChromeBrowser({ key: key ?? "", bin: chrome });
    try {
      await b.cmd("doctor", ["open", "about:blank"]);
      add("ok", "chrome", `Chrome ${await b.version()} starts headless (${chrome})`);
    } catch (e) {
      add("fail", "chrome", `${chrome}: ${e instanceof Error ? e.message : e}`);
    } finally {
      await b.close("doctor");
    }
  }

  const store = await new ManifestStore(paths, siteDir).load();
  for (const br of store.broken) add("warn", "sites", `invalid manifest ${br.path}`);
  for (const s of store.sites)
    if (!s.trusted)
      add(
        "warn",
        "sites",
        `${s.manifest.site.id} is not trusted: mcp-anything trust ${s.manifest.site.id}`,
      );
  add(
    "ok",
    "sites",
    `${store.sites.length} site(s): ${store.sites.map((s) => s.manifest.site.id).join(", ") || "none"}`,
  );
  return checks;
}
