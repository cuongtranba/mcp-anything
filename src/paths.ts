import { chmod, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { sha256 } from "./util/hash.ts";

export interface Paths {
  home: string;
  config: string;
  agentBrowserConfig: string;
  trust: string;
  sites: string;
  state: string;
  profile: string;
  captures: string;
  evals: string;
  traces: string;
  reports: string;
}

export function defaultHome(): string {
  return process.env.MCPA_HOME || join(homedir(), ".mcp-anything");
}

export function pathsFor(home: string = defaultHome()): Paths {
  return {
    home,
    config: join(home, "config.json"),
    agentBrowserConfig: join(home, "agent-browser.json"),
    trust: join(home, "trust.json"),
    sites: join(home, "sites"),
    state: join(home, "state"),
    profile: join(home, "profile"),
    captures: join(home, "captures"),
    evals: join(home, "evals"),
    traces: join(home, "traces"),
    reports: join(home, "reports"),
  };
}

/** Create the home directory tree with owner-only permissions. */
export async function ensureHome(p: Paths): Promise<void> {
  for (const dir of [
    p.home,
    p.sites,
    p.state,
    p.profile,
    p.captures,
    p.evals,
    p.traces,
    p.reports,
  ]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
  }
  const ab = Bun.file(p.agentBrowserConfig);
  if (!(await ab.exists())) await Bun.write(ab, "{}\n");
}

/** agent-browser namespace for a home directory, so separate homes never share browser daemons. */
export function namespaceFor(home: string): string {
  return `mcpa-${sha256(home).slice(0, 10)}`;
}
