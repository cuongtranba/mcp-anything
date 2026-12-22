/**
 * The performance baseline: fixed scenarios against the local fixture site, with a real Chrome,
 * through the public API. For each scenario it reports the browser commands one call sends (exact, the same on every machine) and the wall time of each call (machine-bound).
 *
 *   bun bench/run.ts               run, then fail when a command count differs from bench/baseline.json
 *   bun bench/run.ts --update      run, then write the command counts to bench/baseline.json
 *   bun bench/run.ts --src DIR     measure another checkout's engine (bench/ab.ts uses it for the base)
 *   bun bench/run.ts --out FILE    also write every sample as JSON
 *
 * Timing is gated by bench/ab.ts, which compares two commits on the same machine (ADR 0027).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type * as Engine from "../src/index.ts";
import { startFixture } from "../test/fixture-site/server.ts";
import { fixtureManifest } from "../test/helpers.ts";

export const BASELINE_PATH = new URL("./baseline.json", import.meta.url).pathname;
const REPO = new URL("..", import.meta.url).pathname;
const STATE_KEY = "b".repeat(64);

export interface ScenarioResult {
  /** Browser commands one call sends; null where no browser is involved. */
  commands: number | null;
  ms: number[];
}

export interface RunResult {
  src: string;
  scenarios: Record<string, ScenarioResult>;
}

export interface Baseline {
  scenarios: Record<string, { commands: number | null }>;
}

interface Call {
  tool: string;
  input: (i: number) => Record<string, unknown>;
  /** The strategy that must answer: a fallback here would measure something else. */
  strategy: "request" | "ui";
}

/** Calls on a running browser session: the cost of a tool call a user waits for. */
const WARM: Record<string, Call> = {
  read_request: { tool: "search_notes", input: () => ({ query: "bun" }), strategy: "request" },
  read_graphql: { tool: "get_note", input: () => ({ id: "n1" }), strategy: "request" },
  write_request: {
    tool: "create_note",
    input: (i) => ({ title: `bench note ${i}` }),
    strategy: "request",
  },
  read_ui_fallback: { tool: "signed_search", input: () => ({ query: "bun" }), strategy: "ui" },
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

export { median };

/** The driver an engine runs its tools on: before ADR 0033 that was agent-browser. */
export function runtimeBrowser(
  engine: typeof Engine,
  paths: Engine.Paths,
  key: string,
): Engine.ChromeBrowser {
  if (engine.ChromeBrowser) return new engine.ChromeBrowser({ key, idleTimeoutMs: 120_000 });
  return new engine.AgentBrowser({
    configPath: paths.agentBrowserConfig,
    key,
    namespace: engine.namespaceFor(paths.home),
    cwd: paths.home,
    idleTimeoutMs: 120_000,
  }) as unknown as Engine.ChromeBrowser;
}

/** One count per scenario: every call of a scenario must send the same commands. */
function oneCount(name: string, counts: number[]): number {
  const distinct = [...new Set(counts)];
  if (distinct.length !== 1)
    throw new Error(`${name}: calls sent different command counts (${counts.join(", ")})`);
  return distinct[0] as number;
}

export async function runBench(o: { src: string; iterations: number }): Promise<RunResult> {
  const engine: typeof Engine = await import(join(o.src, "src/index.ts"));
  process.env.MCPA_STATE_KEY = STATE_KEY;
  const home = await mkdtemp(join(tmpdir(), "mcpa-bench-"));
  const paths = engine.pathsFor(home);
  await engine.ensureHome(paths);
  const browser = runtimeBrowser(engine, paths, STATE_KEY);
  const sessions = new engine.Sessions(browser, paths);
  const fixture = startFixture();
  const m = engine.Manifest.parse(await fixtureManifest(fixture.origin));
  const scenarios: Record<string, ScenarioResult> = {};
  try {
    await login(browser, sessions, m);
    const exec = new engine.Executor(sessions, { requestTimeoutMs: 10_000, stepTimeoutMs: 15_000 });
    const session = sessions.runtimeSession(m.site.id);
    let commands = 0;
    browser.observe(session, () => {
      commands++;
    });
    const timed = async (name: string, call: Call, i: number) => {
      commands = 0;
      const start = performance.now();
      const r = await exec.call(m, call.tool, call.input(i));
      const ms = performance.now() - start;
      if (r.strategy !== call.strategy)
        throw new Error(`${name}: answered by ${r.strategy}, expected ${call.strategy}`);
      return { ms, commands };
    };

    // The first call of a session launches the browser with the saved login.
    const cold: number[] = [];
    const coldCounts: number[] = [];
    for (let i = 0; i < Math.max(3, Math.ceil(o.iterations / 3)); i++) {
      await sessions.shutdown();
      const r = await timed("read_cold", WARM.read_request as Call, i);
      cold.push(r.ms);
      coldCounts.push(r.commands);
    }
    scenarios.read_cold = { commands: oneCount("read_cold", coldCounts), ms: cold };

    for (const [name, call] of Object.entries(WARM)) {
      await timed(name, call, -1); // warm-up: token caches, compiled validators
      const ms: number[] = [];
      const counts: number[] = [];
      for (let i = 0; i < o.iterations; i++) {
        const r = await timed(name, call, i);
        ms.push(r.ms);
        counts.push(r.commands);
      }
      scenarios[name] = { commands: oneCount(name, counts), ms };
    }
  } finally {
    await sessions.shutdown().catch(() => undefined);
    await browser.close(sessions.loginSession(m.site.id));
    fixture.stop();
    await rm(home, { recursive: true, force: true });
  }
  scenarios.serve_start = { commands: null, ms: await serveStart(o.src, o.iterations) };
  return { src: o.src, scenarios };
}

/** Log in through the fixture's login form, as a user would in the login window. */
async function login(
  browser: Engine.BrowserDriver,
  sessions: Engine.Sessions,
  m: Engine.Manifest,
): Promise<void> {
  const done = sessions.login(m, { headed: false, timeoutMs: 60_000, pollMs: 250 });
  const s = sessions.loginSession(m.site.id);
  const deadline = Date.now() + 30_000;
  for (;;) {
    const url = browser.hasLaunch(s) ? await browser.url(s).catch(() => "") : "";
    if (url.includes("/login")) break;
    if (Date.now() > deadline) throw new Error("bench: the login page never opened");
    await Bun.sleep(100);
  }
  await browser.cmd(s, ["find", "label", "Username", "fill", "alice"]);
  await browser.cmd(s, ["find", "label", "Password", "fill", "pw"]);
  await browser.cmd(s, ["find", "role", "button", "click", "--name", "Sign in"]);
  await done;
  if (!(await sessions.hasState(m.site.id))) throw new Error("bench: login saved no state");
}

/** `serve` on stdio, from spawn to the answer of tools/list: what a host waits for at start. */
async function serveStart(src: string, iterations: number): Promise<number[]> {
  const home = await mkdtemp(join(tmpdir(), "mcpa-bench-serve-"));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  const ms: number[] = [];
  try {
    for (let i = 0; i < iterations; i++) {
      const client = new Client({ name: "mcpa-bench", version: "0.0.0" });
      const start = performance.now();
      await client.connect(
        new StdioClientTransport({
          command: "bun",
          args: [join(src, "src/cli.ts"), "serve"],
          env: { ...env, MCPA_HOME: home, MCPA_STATE_KEY: STATE_KEY },
          stderr: "pipe",
        }),
      );
      const { tools } = await client.listTools();
      ms.push(performance.now() - start);
      await client.close();
      if (!tools.length) throw new Error("serve_start: tools/list was empty");
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  return ms;
}

/** Differences between measured command counts and the baseline; empty means it matches. */
export function compareCounts(run: RunResult, base: Baseline): string[] {
  const out: string[] = [];
  const names = new Set([...Object.keys(run.scenarios), ...Object.keys(base.scenarios)]);
  for (const name of names) {
    const now = run.scenarios[name]?.commands;
    const was = base.scenarios[name]?.commands;
    if (now === undefined) out.push(`${name}: in the baseline but no longer measured`);
    else if (was === undefined) out.push(`${name}: not in the baseline`);
    else if (now !== was)
      out.push(
        `${name}: ${now} browser commands per call, baseline ${was} (${
          (now ?? 0) > (was ?? 0) ? "a regression" : "an improvement: update the baseline"
        })`,
      );
  }
  return out;
}

export function toBaseline(run: RunResult): Baseline {
  const scenarios: Baseline["scenarios"] = {};
  for (const [name, r] of Object.entries(run.scenarios)) scenarios[name] = { commands: r.commands };
  return { scenarios };
}

export async function readBaseline(): Promise<Baseline> {
  return (await Bun.file(BASELINE_PATH).json()) as Baseline;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      src: { type: "string", default: REPO },
      out: { type: "string" },
      iterations: { type: "string", default: "15" },
      update: { type: "boolean", default: false },
      "no-check": { type: "boolean", default: false },
    },
  });
  const run = await runBench({ src: resolve(values.src), iterations: Number(values.iterations) });
  if (values.out) await Bun.write(values.out, `${JSON.stringify(run, null, 2)}\n`);
  console.log("scenario          commands  median ms   min ms   max ms");
  for (const [name, r] of Object.entries(run.scenarios))
    console.log(
      `${name.padEnd(18)}${String(r.commands ?? "-").padStart(8)}${median(r.ms).toFixed(0).padStart(11)}${Math.min(
        ...r.ms,
      )
        .toFixed(0)
        .padStart(9)}${Math.max(...r.ms)
        .toFixed(0)
        .padStart(9)}`,
    );
  if (values.update) {
    await Bun.write(BASELINE_PATH, `${JSON.stringify(toBaseline(run), null, 2)}\n`);
    console.log(`wrote ${BASELINE_PATH}`);
    return 0;
  }
  if (values["no-check"]) return 0;
  const diffs = compareCounts(run, await readBaseline());
  if (diffs.length) {
    console.error(`\nCommand counts differ from bench/baseline.json:\n  ${diffs.join("\n  ")}`);
    console.error("If the change is intended, run `bun run bench:update` and commit the baseline.");
    return 1;
  }
  console.log("\nCommand counts match bench/baseline.json.");
  return 0;
}

if (import.meta.main) process.exit(await main());
