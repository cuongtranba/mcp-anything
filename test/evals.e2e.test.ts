import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { type E2E, makeE2E } from "./e2e-env.ts";
import { clone, fixtureManifest } from "./helpers.ts";
import { cli, connect } from "./mcp-client.ts";

interface CaseResult {
  name: string;
  passed: boolean;
  error?: string;
}
interface EvalResult {
  tool: string;
  status: string;
  skipped?: string;
  strategies: { strategyIndex: number; passed: boolean; cases: CaseResult[] }[];
}
interface SiteInfo {
  id: string;
  tools: { name: string; status: string }[];
}

let env: E2E;
let manifest: Record<string, unknown>;
const clients: Client[] = [];
const open = async (args: string[] = []) => {
  const c = await connect(env.paths.home, args);
  clients.push(c);
  return c;
};
const fixtureNames = async (c: Client) =>
  (await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith("fixture_"));
const evalSite = async (c: Client, args: Record<string, unknown>) => {
  const r = await c.callTool({ name: "mcpa_eval", arguments: { site: "fixture", ...args } });
  expect(r.isError).toBeFalsy();
  return (r.structuredContent as { results: EvalResult[] }).results;
};
const statusOf = async (c: Client) => {
  const r = await c.callTool({ name: "mcpa_sites", arguments: {} });
  const site = (r.structuredContent as { sites: SiteInfo[] }).sites.find((s) => s.id === "fixture");
  return Object.fromEntries((site?.tools ?? []).map((t) => [t.name, t.status]));
};

beforeAll(async () => {
  env = await makeE2E();
  manifest = (await fixtureManifest(env.fixture.origin)) as Record<string, unknown>;
  await env.login();
});
afterAll(async () => {
  for (const c of clients) await c.close().catch(() => undefined);
  await env?.cleanup();
});

describe("evals", () => {
  test("read evals verify tools, and verified tools are served without --all", async () => {
    const c = await open();
    const w = await c.callTool({ name: "builder_write", arguments: { manifest } });
    expect((w.structuredContent as { written: boolean }).written).toBe(true);
    expect(await fixtureNames(c)).toEqual([]);

    const results = await evalSite(c, {});
    const by = Object.fromEntries(results.map((r) => [r.tool, r]));
    expect(by.search_notes?.status).toBe("verified");
    expect(by.get_note?.status).toBe("verified");
    expect(by.create_note?.skipped).toBeDefined();
    expect(env.fixture.writes).toHaveLength(0);
    // The request strategy cannot replay a JS-signed, single-use request; the UI strategy can.
    expect(by.signed_search?.status).toBe("degraded");
    expect(by.signed_search?.strategies.map((s) => s.passed)).toEqual([false, true]);

    const served = await fixtureNames(await open());
    expect(served).toContain("fixture_search_notes");
    expect(served).toContain("fixture_signed_search");
    expect(served).not.toContain("fixture_create_note");
  });

  test("write evals post through every strategy and clean up after themselves", async () => {
    const c = await open();
    const results = await evalSite(c, { writes: true, tools: ["create_note", "delete_note"] });
    const by = Object.fromEntries(results.map((r) => [r.tool, r]));
    expect(by.create_note?.status).toBe("verified");
    expect(by.create_note?.strategies.map((s) => s.passed)).toEqual([true, true]);
    expect(by.delete_note?.status).toBe("verified");
    expect(env.fixture.writes.length).toBe(2);
    for (const n of env.fixture.writes) expect(env.fixture.notes.has(n.id)).toBe(false);
  });

  test("a live call that falls back marks the tool degraded, and drift evals name the failing strategy", async () => {
    env.fixture.flags.drift = true;
    const c = await open();
    const r = await c.callTool({ name: "fixture_search_notes", arguments: { query: "bun" } });
    expect(r.isError).toBeFalsy();
    expect(r._meta).toEqual({ "mcp-anything/strategy": "ui" });
    expect((await statusOf(c)).fixture_search_notes).toBe("degraded");

    const results = await evalSite(c, { drift: true });
    expect(results.map((x) => x.tool).sort()).toEqual(["search_notes", "signed_search"]);
    const search = results.find((x) => x.tool === "search_notes");
    expect(search?.status).toBe("degraded");
    expect(search?.strategies[0]?.passed).toBe(false);
    expect(search?.strategies[0]?.cases[0]?.error).toStartWith("SELECT_MISMATCH");
    env.fixture.flags.drift = false;
  });

  test("the CLI eval exits non-zero while a tool is not verified", async () => {
    const r = await cli(env.paths.home, ["eval", "fixture", "--tools", "signed_search"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("degraded");
    expect(r.out).toContain("FAIL strategy 0");
  });

  test("editing the manifest resets every tool to unverified", async () => {
    const c = await open();
    const edited = clone(manifest) as { tools: { description: string }[] };
    (edited.tools[0] as { description: string }).description += " (edited)";
    const w = await c.callTool({ name: "builder_write", arguments: { manifest: edited } });
    expect((w.structuredContent as { written: boolean }).written).toBe(true);
    expect(new Set(Object.values(await statusOf(c)))).toEqual(new Set(["unverified"]));
    expect(await fixtureNames(await open())).toEqual([]);
  });
});
