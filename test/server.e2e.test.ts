import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { type E2E, makeE2E } from "./e2e-env.ts";
import { fixtureManifest } from "./helpers.ts";
import { cli, connect } from "./mcp-client.ts";

let env: E2E;
const clients: Client[] = [];
const open = async (args: string[] = []) => {
  const c = await connect(env.paths.home, args);
  clients.push(c);
  return c;
};
const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);

beforeAll(async () => {
  env = await makeE2E();
  const dir = join(env.paths.sites, "fixture");
  await mkdir(dir, { recursive: true });
  await Bun.write(
    join(dir, "manifest.json"),
    JSON.stringify(await fixtureManifest(env.fixture.origin), null, 2),
  );
});
afterAll(async () => {
  for (const c of clients) await c.close().catch(() => undefined);
  await env?.cleanup();
});

describe("mcp-anything serve", () => {
  test("an untrusted user manifest is not served", async () => {
    const c = await open(["--all"]);
    expect((await names(c)).filter((n) => n.startsWith("fixture_"))).toEqual([]);
    const sites = (await c.callTool({ name: "mcpa_sites", arguments: {} })).structuredContent as {
      sites: { id: string; trusted: boolean }[];
    };
    expect(sites.sites.find((s) => s.id === "fixture")?.trusted).toBe(false);
  });

  test("after trust, unverified tools stay hidden unless --all is given", async () => {
    const t = await cli(env.paths.home, ["trust", "fixture", "--yes"]);
    expect(t.code).toBe(0);
    expect(t.out).toContain("Write tools: create_note (write), delete_note (destructive)");
    expect((await names(await open())).filter((n) => n.startsWith("fixture_"))).toEqual([]);
    expect(
      (await names(await open(["--all"]))).filter((n) => n.startsWith("fixture_")).sort(),
    ).toEqual([
      "fixture_create_note",
      "fixture_delete_note",
      "fixture_get_note",
      "fixture_search_notes",
      "fixture_signed_search",
    ]);
  });

  test("site tools carry the manifest's schemas and effect annotations", async () => {
    const tools = (await (await open(["--all"])).listTools()).tools;
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.fixture_search_notes?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(byName.fixture_create_note?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(byName.fixture_delete_note?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(byName.fixture_search_notes?.inputSchema).toEqual(env.manifest.tools[0]?.input as never);
    expect(byName.fixture_search_notes?.outputSchema).toEqual(
      env.manifest.tools[0]?.output as never,
    );
  });

  test("a tool call returns structured content that matches the output schema", async () => {
    const c = await open(["--all"]);
    const before = (await c.callTool({
      name: "fixture_search_notes",
      arguments: { query: "bun" },
    })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(before.isError).toBe(true);
    expect(before.content[0]?.text).toStartWith("LOGIN_REQUIRED");

    await env.login();
    const r = await c.callTool({ name: "fixture_search_notes", arguments: { query: "bun" } });
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as { items: unknown[] }).items).toHaveLength(2);
    expect(r._meta).toEqual({ "mcp-anything/strategy": "request" });
  });

  test("invalid arguments come back as a tool error, not a crash", async () => {
    const r = (await (
      await open(["--all"])
    ).callTool({ name: "fixture_get_note", arguments: { id: 5 } })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toStartWith("INPUT_INVALID");
  });
});
