/**
 * Locator benchmark: how agents and UI steps find elements, measured with the real agent-browser
 * on the fixture site's /products page. Report only: it gates nothing (ADR 0027 gates counts and
 * timing of tool calls; this compares locator kinds and builder behaviour).
 *
 *   bun bench/locators.ts [--src DIR] [--rows 3000] [--samples 20] [--rounds 3] [--out FILE]
 *
 * 1. lookup: one browser command that finds an element on a page of --rows items, per
 *    locator kind (CSS on a stable attribute, a positional CSS path, a snapshot ref, role+name,
 *    text, placeholder), and the interactive snapshot the builder takes after every action.
 * 2. locale: targets recorded on the English page and replayed by the engine (builder_try_ui) on
 *    the Vietnamese one, whose markup is the same.
 * 3. refs: builder_act clicks a snapshot ref after the page re-rendered in one of the ways real
 *    lists do (fixture /products modes), and the outcome is checked against the item the snapshot
 *    named: correct, wrong (another item was clicked) or error.
 *
 * --src measures another checkout's engine with this checkout's harness and fixture, as
 * bench/ab.ts does. Times are wall clock on this machine; they say nothing about model latency.
 */
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type * as Engine from "../src/index.ts";
import { type Fixture, startFixture } from "../test/fixture-site/server.ts";
import { fixtureManifest } from "../test/helpers.ts";
import { runtimeBrowser } from "./run.ts";

const REPO = new URL("..", import.meta.url).pathname;
const STATE_KEY = "d".repeat(64);
/** builder_act returns at most this much snapshot text (SNAPSHOT_MAX in src/probe/probes.ts). */
const BUILDER_SNAPSHOT_MAX = 8000;

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? Number.NaN;
};
const stats = (ms: number[]) => ({
  p50: +pct(ms, 0.5).toFixed(1),
  p95: +pct(ms, 0.95).toFixed(1),
  n: ms.length,
});

async function until(fn: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`bench: timed out waiting for ${what}`);
    await Bun.sleep(50);
  }
}

async function login(b: Engine.BrowserDriver, sessions: Engine.Sessions, m: Engine.Manifest) {
  const done = sessions.login(m, { headed: false, timeoutMs: 60_000, pollMs: 250 });
  const s = sessions.loginSession(m.site.id);
  const deadline = Date.now() + 30_000;
  while (!(b.hasLaunch(s) && (await b.url(s).catch(() => "")).includes("/login"))) {
    if (Date.now() > deadline) throw new Error("bench: the login page never opened");
    await Bun.sleep(100);
  }
  await b.cmd(s, ["find", "label", "Username", "fill", "alice"]);
  await b.cmd(s, ["find", "label", "Password", "fill", "pw"]);
  await b.cmd(s, ["find", "role", "button", "click", "--name", "Sign in"]);
  await done;
}

interface Lookup {
  kind: string;
  args: string[];
  /** Text the found element must have, so a lookup that finds another element counts as wrong. */
  expect?: string;
}

/** Part 1: one command per lookup on a long list, through the runtime's driver (refs: the probe's). */
async function lookups(
  b: Engine.BrowserDriver,
  s: string,
  probe: Engine.BrowserDriver,
  origin: string,
  rows: number,
  samples: number,
) {
  for (const d of [b, probe]) await d.cmd(s, ["open", `${origin}/products?n=${rows}`]);
  const k = Math.floor(rows / 2);
  const snaps: { ms: number; chars: number; refs: number; visibleRefs: number }[] = [];
  let refs: Record<string, { role?: string; name?: string }> = {};
  for (let i = 0; i < Math.max(3, Math.ceil(samples / 4)); i++) {
    const t0 = performance.now();
    const r = await probe.cmd<{ snapshot?: string; refs?: typeof refs }>(s, [
      "snapshot",
      "-i",
      "-c",
    ]);
    const text = r.snapshot ?? "";
    refs = r.refs ?? {};
    snaps.push({
      ms: performance.now() - t0,
      chars: text.length,
      refs: Object.keys(refs).length,
      visibleRefs: (text.slice(0, BUILDER_SNAPSHOT_MAX).match(/\[ref=/g) ?? []).length,
    });
  }
  const ref = Object.entries(refs).find(([, r]) => r.name === `Buy ${k}`)?.[0];
  const kinds: Lookup[] = [
    {
      kind: "css attribute",
      args: ["get", "text", `button[data-sku='p${k}']`],
      expect: `Buy ${k}`,
    },
    {
      kind: "css positional",
      args: ["get", "text", `ul.products > li:nth-of-type(${k + 1}) > button`],
      expect: `Buy ${k}`,
    },
    { kind: "snapshot ref", args: ["get", "text", `@${ref}`], expect: `Buy ${k}` },
    {
      kind: "role+name exact",
      args: ["find", "role", "button", "text", "--name", `Buy ${k}`, "--exact"],
      expect: `Buy ${k}`,
    },
    {
      kind: "role+name substring",
      args: ["find", "role", "button", "text", "--name", `Buy ${k}`],
      expect: `Buy ${k}`,
    },
    { kind: "text", args: ["find", "text", `Product ${k}`, "text"], expect: `Product ${k}` },
    { kind: "placeholder", args: ["find", "placeholder", "Search products", "text"] },
  ];
  const out = [];
  for (const l of kinds) {
    const ms: number[] = [];
    let ok = 0;
    let wrong = 0;
    for (let i = 0; i < samples; i++) {
      const t0 = performance.now();
      const r = await (l.kind === "snapshot ref" ? probe : b)
        .cmd<{ text?: string }>(s, l.args)
        .catch(() => undefined);
      ms.push(performance.now() - t0);
      if (!r) continue;
      if (l.expect === undefined || r.text?.trim() === l.expect) ok++;
      else wrong++;
    }
    out.push({ kind: l.kind, ...stats(ms), ok, wrong });
  }
  return {
    rows,
    snapshot: {
      ...stats(snaps.map((x) => x.ms)),
      chars: snaps.at(-1)?.chars,
      refs: snaps.at(-1)?.refs,
      refsInBuilderOutput: snaps.at(-1)?.visibleRefs,
    },
    lookups: out,
  };
}

type Tool = <T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
) => Promise<T>;

/** Part 2: targets recorded on the English page, replayed by the engine on both languages. */
async function locale(tool: Tool, fx: Fixture) {
  const url = (lang: string) => `${fx.origin}/products?lang=${lang}`;
  await tool("builder_probe_start", { site: "fixture", url: url("en") });
  const clicked = await tool<{ locator?: { css: string } }>("builder_act", {
    site: "fixture",
    action: "click",
    target: { role: "button", name: "Buy 1", exact: true },
  });
  const filled = await tool<{ locator?: { css: string } }>("builder_act", {
    site: "fixture",
    action: "fill",
    target: { placeholder: "Search products" },
    value: "x",
  });
  await tool("builder_probe_stop", { site: "fixture" });
  const clickTargets: Record<string, unknown> = {
    "role+name": { role: "button", name: "Buy 1", exact: true },
    text: { text: "Buy 1", exact: true },
    "css from builder_act": clicked.locator ? { css: clicked.locator.css } : undefined,
  };
  const fillTargets: Record<string, unknown> = {
    placeholder: { placeholder: "Search products" },
    "css from builder_act": filled.locator ? { css: filled.locator.css } : undefined,
  };
  const out = [];
  for (const lang of ["en", "vi"]) {
    for (const [kind, target] of Object.entries(clickTargets)) {
      if (!target) {
        out.push({ lang, step: "click Buy 1", kind, result: "no locator" });
        continue;
      }
      fx.events.length = 0;
      const r = await tool("builder_try_ui", {
        site: "fixture",
        steps: [{ open: url(lang) }, { click: target }],
      }).then(
        () => "ok",
        () => "not found",
      );
      if (r === "ok") await until(() => fx.events.length > 0, "the click beacon");
      const right = fx.events.includes("click:p1");
      out.push({
        lang,
        step: "click Buy 1",
        kind,
        result: r === "ok" ? (right ? "ok" : "wrong") : r,
      });
    }
    for (const [kind, target] of Object.entries(fillTargets)) {
      const r = target
        ? await tool("builder_try_ui", {
            site: "fixture",
            steps: [{ open: url(lang) }, { fill: { target, value: "x" } }],
          }).then(
            () => "ok",
            () => "not found",
          )
        : "no locator";
      out.push({ lang, step: "fill the search box", kind, result: r });
    }
  }
  return { recorded: { click: clicked.locator, fill: filled.locator }, replay: out };
}

const MODES: { mode: string; same?: boolean; nth?: number; expect: "p1" | "error" }[] = [
  { mode: "none", expect: "p1" },
  { mode: "clone", expect: "p1" },
  { mode: "reorder", expect: "p1" },
  { mode: "rotate", expect: "p1" },
  { mode: "shift", expect: "error" },
  { mode: "remove", expect: "error" },
  // The page reloads itself: the old document is gone, the same item is on the new one.
  { mode: "navigate", expect: "p1" },
  { mode: "rotate", same: true, nth: 1, expect: "p1" },
];

/** Part 3: builder_act on a ref after the page re-rendered; outcome, latency and commands. */
async function refs(tool: Tool, fx: Fixture, log: string, rounds: number) {
  const out = [];
  const commands = async () =>
    (
      await Bun.file(log)
        .text()
        .catch(() => "")
    )
      .split("\n")
      .filter((l) => l.startsWith("mcpa-probe-")).length;
  for (const m of MODES) {
    const outcomes: Record<string, number> = { correct: 0, wrong: 0, error: 0 };
    const ms: number[] = [];
    const cmds: number[] = [];
    let chars = 0;
    for (let i = 0; i < rounds; i++) {
      fx.events.length = 0;
      const start = await tool<{ snapshot: string }>("builder_probe_start", {
        site: "fixture",
        url: `${fx.origin}/products?mode=${m.mode}&at=3000${m.same ? "&same=1" : ""}`,
      });
      if (fx.events.length) throw new Error(`bench: ${m.mode} re-rendered before the snapshot`);
      const name = m.same ? "Buy" : "Buy 1";
      const all = [
        ...start.snapshot.matchAll(new RegExp(`button "${name}" \\[ref=(e\\d+)\\]`, "g")),
      ];
      const ref = all[m.nth ?? 0]?.[1];
      if (!ref) throw new Error(`bench: no ${name} in the snapshot`);
      if (m.mode !== "none") await until(() => fx.events.includes(`changed:${m.mode}`), m.mode);
      if (m.mode === "navigate") await Bun.sleep(300); // let the reload start; it sends no beacon
      const before = await commands();
      const t0 = performance.now();
      const r = await tool<{ snapshot: string }>("builder_act", {
        site: "fixture",
        action: "click",
        target: { ref: `@${ref}` },
      }).catch(() => undefined);
      ms.push(performance.now() - t0);
      cmds.push((await commands()) - before);
      if (!r) outcomes.error = (outcomes.error ?? 0) + 1;
      else {
        chars = r.snapshot.length;
        await until(() => fx.events.some((e) => e.startsWith("click:")), "the click beacon");
        const right = fx.events.includes("click:p1");
        outcomes[right ? "correct" : "wrong"] = (outcomes[right ? "correct" : "wrong"] ?? 0) + 1;
      }
      await tool("builder_probe_stop", { site: "fixture" });
    }
    out.push({
      scenario: `${m.mode}${m.same ? " (same names)" : ""}`,
      expected: m.expect,
      ...outcomes,
      act: stats(ms),
      commands: [...new Set(cmds)].join("/"),
      snapshotChars: chars,
    });
  }
  return out;
}

async function main() {
  const { values } = parseArgs({
    options: {
      src: { type: "string", default: REPO },
      rows: { type: "string", default: "3000" },
      samples: { type: "string", default: "20" },
      rounds: { type: "string", default: "3" },
      out: { type: "string" },
    },
  });
  const src = resolve(values.src);
  const engine: typeof Engine = await import(join(src, "src/index.ts"));
  process.env.MCPA_STATE_KEY = STATE_KEY;
  const home = await mkdtemp(join(tmpdir(), "mcpa-loc-"));
  const paths = engine.pathsFor(home);
  await engine.ensureHome(paths);
  const b = runtimeBrowser(engine, paths, STATE_KEY);
  // Snapshots and refs are the probe's, which runs on agent-browser.
  const probe = new engine.AgentBrowser({
    configPath: paths.agentBrowserConfig,
    key: STATE_KEY,
    namespace: engine.namespaceFor(home),
    cwd: home,
    idleTimeoutMs: 120_000,
  });
  const sessions = new engine.Sessions(b, paths);
  const fx = startFixture();
  const m = engine.Manifest.parse(await fixtureManifest(fx.origin));
  const log = join(home, "commands.log");
  const bin = join(home, "agent-browser-counting");
  await Bun.write(
    bin,
    `#!/bin/sh\necho "$AGENT_BROWSER_SESSION $1" >> "${log}"\nexec agent-browser "$@"\n`,
  );
  await chmod(bin, 0o755);
  let client: Client | undefined;
  try {
    await login(b, sessions, m);
    const s = await sessions.ensure(m);
    probe.setLaunch(s, { state: sessions.encryptedStateFile(m.site.id) });
    const part1 = await lookups(
      b,
      s,
      probe,
      fx.origin,
      Number(values.rows),
      Number(values.samples),
    );
    await sessions.shutdown();
    await probe.close(s);
    client = new Client({ name: "mcpa-bench-locators", version: "0.0.0" });
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    await client.connect(
      new StdioClientTransport({
        command: "bun",
        args: [join(src, "src/cli.ts"), "serve", "--all"],
        env: { ...env, MCPA_HOME: home, MCPA_STATE_KEY: STATE_KEY, MCPA_AGENT_BROWSER_BIN: bin },
        stderr: "pipe",
      }),
    );
    const c = client;
    const tool: Tool = async (name, args) => {
      const r = (await c.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { text: string }[];
        structuredContent?: unknown;
      };
      if (r.isError) throw new Error(r.content[0]?.text);
      return r.structuredContent as never;
    };
    const part2 = await locale(tool, fx);
    const part3 = await refs(tool, fx, log, Number(values.rounds));
    const result = {
      src,
      agentBrowser: await probe.version(),
      platform: `${process.platform} ${process.arch}`,
      bun: Bun.version,
      lookup: part1,
      locale: part2,
      refs: part3,
    };
    if (values.out) await Bun.write(values.out, `${JSON.stringify(result, null, 2)}\n`);
    console.log(
      `engine ${src}; agent-browser ${result.agentBrowser}; ${result.platform}; bun ${result.bun}`,
    );
    console.log(`\n1. lookup on ${part1.rows} items (ms per browser command)`);
    console.table(part1.lookups);
    console.log("snapshot -i -c:", part1.snapshot);
    console.log("\n2. locale: recorded on en, replayed by the engine");
    console.table(part2.replay);
    console.log("\n3. refs: builder_act click on a ref after the page re-rendered");
    console.table(
      part3.map((r) => ({ ...r, act: `p50 ${r.act.p50} / p95 ${r.act.p95} (n ${r.act.n})` })),
    );
  } finally {
    await client?.close().catch(() => undefined);
    await sessions.shutdown().catch(() => undefined);
    await b.close(sessions.loginSession(m.site.id));
    fx.stop();
    await rm(home, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
