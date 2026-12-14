import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import { type E2E, makeE2E } from "./e2e-env.ts";
import { fixtureManifest } from "./helpers.ts";
import { connect } from "./mcp-client.ts";

let env: E2E;
let client: Client;
const seen: string[] = [];
async function tool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const r = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text: string }[];
    structuredContent?: unknown;
  };
  seen.push(JSON.stringify(r));
  if (r.isError) throw new Error(r.content[0]?.text);
  return r.structuredContent as T;
}

interface Summary {
  captureId: string;
  endpoints: {
    id: string;
    method: string;
    urlTemplate: string;
    kind: string;
    operationName?: string;
    inputs: string[];
    volatile: string[];
    triggeredBy: string[];
  }[];
}
let summary: Summary;

beforeAll(async () => {
  env = await makeE2E();
  await env.login();
  client = await connect(env.paths.home, ["--all"]);
});
afterAll(async () => {
  await client?.close().catch(() => undefined);
  await env?.cleanup();
});

describe("probe and builder tools", () => {
  test("probing two searches yields a templated endpoint with the typed query as input", async () => {
    const start = await tool<{ snapshot: string; loggedInState: boolean }>("builder_probe_start", {
      site: "fixture",
      url: `${env.fixture.origin}/`,
    });
    expect(start.loggedInState).toBe(true);
    expect(start.snapshot).toContain("Search notes");
    for (const q of ["bun", "pasta"]) {
      await tool("builder_act", {
        site: "fixture",
        action: "fill",
        target: { placeholder: "Search notes" },
        value: q,
      });
      await tool("builder_act", {
        site: "fixture",
        action: "click",
        target: { role: "button", name: "Search" },
      });
    }
    for (const q of ["bun", "pasta"])
      await tool("builder_act", {
        site: "fixture",
        action: "open",
        url: `${env.fixture.origin}/signed-search?q=${q}`,
      });
    summary = await tool<Summary>("builder_probe_stop", { site: "fixture" });

    const search = summary.endpoints.find((e) => e.urlTemplate.endsWith("/api/notes/search"));
    expect(search?.method).toBe("GET");
    expect(search?.inputs).toEqual(["query:q"]);
    expect(search?.triggeredBy[0]).toStartWith('click button "Search"');
  });

  test("GraphQL calls are grouped by operation name", () => {
    const gql = summary.endpoints.filter((e) => e.kind === "graphql");
    expect(gql.map((e) => e.operationName)).toEqual(["NoteById"]);
  });

  test("a per-request signature is flagged volatile", () => {
    const signed = summary.endpoints.find((e) => e.urlTemplate.endsWith("/api/signed/search"));
    expect(signed?.volatile).toEqual(["query:sig"]);
  });

  test("endpoint detail is redacted: no session cookie or CSRF value, and the raw HAR is deleted", async () => {
    for (const e of summary.endpoints)
      await tool("builder_endpoint", { captureId: summary.captureId, endpointId: e.id });
    const everything = seen.join("\n");
    for (const secret of [...env.fixture.sessionIds(), ...env.fixture.csrfTokens()]) {
      expect(everything.includes(secret)).toBe(false);
    }
    const files = await readdir(join(env.paths.captures, summary.captureId));
    expect(files).toEqual(["catalog.json"]);
  });

  test("try_request calls the search API replayable and the signed API not replayable", async () => {
    const search = await tool<{ verdict: string; checks: { name: string; passed: boolean }[] }>(
      "builder_try_request",
      {
        site: "fixture",
        request: {
          method: "GET",
          url: `${env.fixture.origin}/api/notes/search`,
          query: { q: "{{query}}" },
        },
        select: { items: { from: "data.items[]", fields: { title: "title" } } },
        input: { query: "bun" },
        altInput: { query: "pasta" },
      },
    );
    expect(search.verdict).toBe("replayable");
    expect(search.checks.map((c) => c.name)).toEqual([
      "first call",
      "same input again",
      "different input",
      "after reloading the start page",
    ]);

    const signed = await tool<{ verdict: string; checks: { passed: boolean; detail?: string }[] }>(
      "builder_try_request",
      {
        site: "fixture",
        request: {
          method: "GET",
          url: `${env.fixture.origin}/api/signed/search`,
          query: { q: "{{query}}", ts: "1", sig: "abc" },
        },
        input: { query: "bun" },
      },
    );
    expect(signed.verdict).toBe("not_replayable");
    expect(signed.checks[0]?.detail).toContain("HTTP 403");
  });

  test("builder_write saves and trusts the manifest, and a change bumps the version with a diff", async () => {
    const m = await fixtureManifest(env.fixture.origin);
    const first = await tool<{ written: boolean; version: string; diff: string }>("builder_write", {
      manifest: m,
    });
    expect(first).toMatchObject({ written: true, version: "0.1.0", diff: "(new manifest)" });
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("fixture_search_notes");

    (m.tools[0] as { description: string }).description = "Search notes by keyword or phrase.";
    const second = await tool<{ written: boolean; version: string; diff: string }>(
      "builder_write",
      { manifest: m },
    );
    expect(second.version).toBe("0.1.1");
    expect(second.diff).toContain('+       "description": "Search notes by keyword or phrase.",');
  });

  test("builder_write refuses a manifest with a secret literal and writes nothing", async () => {
    const m = await fixtureManifest(env.fixture.origin);
    const create = m.tools[2] as { strategies: { request: { headers: Record<string, string> } }[] };
    (create.strategies[0] as { request: { headers: Record<string, string> } }).request.headers[
      "x-csrf-token"
    ] = "hard-coded";
    const r = await tool<{ written: boolean; issues: { code: string }[] }>("builder_write", {
      manifest: m,
    });
    expect(r.written).toBe(false);
    expect(r.issues.map((i) => i.code)).toContain("secret");
  });

  // Regression: agent-browser's HAR missed the first load of a tab opened by an action, so a site
  // whose search opens results in a new tab (VnExpress) had no search endpoint in the catalogue.
  test("a page that an action opens in a new tab is in the catalogue, linked to that action", async () => {
    await tool("builder_probe_start", { site: "fixture", url: `${env.fixture.origin}/popup` });
    for (const q of ["bun", "pasta"]) {
      await tool("builder_act", {
        site: "fixture",
        action: "open",
        url: `${env.fixture.origin}/popup`,
      });
      await tool("builder_act", {
        site: "fixture",
        action: "fill",
        target: { placeholder: "Find in new tab" },
        value: q,
      });
      // Submitted with Enter, as on VnExpress; the label once read "press  Enter".
      const r = await tool<{ url: string }>("builder_act", {
        site: "fixture",
        action: "press",
        key: "Enter",
      });
      expect(r.url).toBe(`${env.fixture.origin}/search?q=${q}`);
    }
    const s = await tool<Summary>("builder_probe_stop", { site: "fixture" });
    const results = s.endpoints.find((e) => e.urlTemplate.endsWith("/search"));
    expect(results?.kind).toBe("html");
    expect(results?.inputs).toEqual(["query:q"]);
    expect(results?.triggeredBy[0]).toBe("press Enter");
  });

  // Regression: a JSON API served as application/javascript (VnExpress's /microservice/weather)
  // was dropped as a static script, so it never reached the catalogue.
  test("a JSON API labelled as JavaScript is catalogued as a JSON endpoint", async () => {
    await tool("builder_probe_start", { site: "fixture", url: `${env.fixture.origin}/weather` });
    const s = await tool<Summary>("builder_probe_stop", { site: "fixture" });
    const weather = s.endpoints.find((e) => e.urlTemplate.endsWith("/api/weather"));
    expect(weather?.kind).toBe("json");
  });
});
