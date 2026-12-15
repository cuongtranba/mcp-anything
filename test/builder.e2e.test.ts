import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import { type E2E, makeE2E, waitFor } from "./e2e-env.ts";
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
    tokens: string[];
    links: string[];
    triggeredBy: string[];
  }[];
  otherOrigins: { origin: string; count: number }[];
}
let summary: Summary;
/** The locators builder_act returned for the search box and its button. */
const located: ({ css: string } | undefined)[] = [];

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
      const filled = await tool<{ locator?: { css: string } }>("builder_act", {
        site: "fixture",
        action: "fill",
        target: { placeholder: "Search notes" },
        value: q,
      });
      const clicked = await tool<{ locator?: { css: string } }>("builder_act", {
        site: "fixture",
        action: "click",
        target: { role: "button", name: "Search" },
      });
      located.splice(0, 2, filled.locator, clicked.locator);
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

  // Role names and placeholders follow the account's language (VnExpress's search button is
  // "Tìm kiếm"), so UI steps built from them broke for anyone who sees the site in another one.
  test("builder_act returns a CSS locator without the element's text that drives the same element", async () => {
    const [input, button] = located;
    for (const l of [input, button]) {
      expect(l?.css).toBeString();
      expect(l?.css).not.toMatch(/search/i);
    }
    const r = await tool<{ output: { items: string[] } }>("builder_try_ui", {
      site: "fixture",
      steps: [
        { open: `${env.fixture.origin}/` },
        { fill: { target: { css: input?.css }, value: "pasta" } },
        { click: { css: button?.css } },
        { wait: { target: { css: "ul.live li" } } },
        {
          extract: {
            as: "items",
            js: "return [...document.querySelectorAll('ul.live li')].map((li) => li.textContent)",
          },
        },
      ],
    });
    expect(r.output.items.length).toBeGreaterThan(0);
  });

  test("GraphQL calls are grouped by operation name", () => {
    const gql = summary.endpoints.filter((e) => e.kind === "graphql");
    expect(gql.map((e) => e.operationName)).toEqual(["NoteById"]);
  });

  // The page sends the id of the first search result to GraphQL. Without the link the id looked
  // like an opaque value, and an agent could not tell it should be the tool's input.
  test("an id the page took from an earlier response is linked to that response", () => {
    const search = summary.endpoints.find((e) => e.urlTemplate.endsWith("/api/notes/search"));
    const gql = summary.endpoints.find((e) => e.operationName === "NoteById");
    expect(gql?.links).toEqual([`body:variables.id ← ${search?.id} data.items[0].id`]);
  });

  test("a per-request signature is flagged volatile", () => {
    const signed = summary.endpoints.find((e) => e.urlTemplate.endsWith("/api/signed/search"));
    expect(signed?.volatile).toEqual(["query:sig"]);
  });

  test("endpoint detail is redacted: no session cookie or CSRF value, and the raw HAR is deleted", async () => {
    for (const e of summary.endpoints)
      await tool("builder_endpoint", { captureId: summary.captureId, endpointId: e.id });
    const everything = seen.join("\n");
    for (const secret of [
      ...env.fixture.sessionIds(),
      ...env.fixture.csrfTokens(),
      ...env.fixture.pageTokens(),
    ]) {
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

  // The Reddit and Google Maps packages drove the UI for every read: a server-rendered results
  // page could not be replayed as a request, so each search opened, waited and scrolled the page.
  test("a server-rendered results page replays as a request, read by extract from the response", async () => {
    const r = await tool<{
      verdict: string;
      sample: { base: string; items: { id: string; title: string }[] };
    }>("builder_try_request", {
      site: "fixture",
      request: { method: "GET", url: `${env.fixture.origin}/search`, query: { q: "{{query}}" } },
      response: { format: "html" },
      extract: {
        js: "return { base: doc.baseURI, items: [...doc.querySelectorAll('li.note')].map((li) => ({ id: li.dataset.id, title: li.querySelector('.title').textContent })) }",
      },
      input: { query: "bun" },
      altInput: { query: "pasta" },
    });
    expect(r.verdict).toBe("replayable");
    expect(r.sample.items).toEqual([
      { id: "n1", title: "Bun is fast" },
      { id: "n2", title: "Bun test runner" },
    ]);
    // Relative links resolve against the response's URL, not the page the session is on.
    expect(r.sample.base).toContain("/search?q=bun");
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

  // Regression: the agent's copy still carried the version it started from, and builder_write saved
  // it as is, so the site's version went back (0.1.2 to 0.1.1 on mcp-reddit).
  test("builder_write never saves a version older than the saved one", async () => {
    const m = await fixtureManifest(env.fixture.origin);
    const stale = m.site.version;
    await tool("builder_write", { manifest: m });
    (m.tools[0] as { description: string }).description = "Search notes by any keyword.";
    const saved = await tool<{ version: string }>("builder_write", { manifest: m });
    (m.tools[0] as { description: string }).description = "Search notes by any word.";
    m.site.version = stale;
    const next = await tool<{ version: string }>("builder_write", { manifest: m });
    const [a, b, c] = saved.version.split(".").map(Number);
    expect(next.version).toBe(`${a}.${b}.${(c ?? 0) + 1}`);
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

  // Facebook keeps its request tokens only in inline script state, so the catalogue flagged them
  // volatile and the agent gave up on the request. A regex token reads them from the page.
  test("a token kept in an inline script becomes a regex token, and the draft request replays", async () => {
    await tool("builder_probe_start", { site: "fixture", url: `${env.fixture.origin}/pinned` });
    await tool("builder_act", {
      site: "fixture",
      action: "open",
      url: `${env.fixture.origin}/pinned`,
    });
    const s = await tool<Summary>("builder_probe_stop", { site: "fixture" });
    const pinned = s.endpoints.find((e) => e.urlTemplate.endsWith("/api/notes/pinned"));
    expect(pinned?.volatile).toEqual([]);
    expect(pinned?.tokens).toEqual(['header:x-page-token ← regex:pageToken":"([\\w-]+)']);

    const { endpoint } = await tool<{
      endpoint: { draft: { strategy: { request: unknown }; tokens: unknown; inputs: string[] } };
    }>("builder_endpoint", { captureId: s.captureId, endpointId: pinned?.id });
    expect(endpoint.draft.tokens).toEqual({
      x_page_token: { from: "regex", pattern: 'pageToken":"([\\w-]+)', group: 1 },
    });
    expect(endpoint.draft.inputs).toEqual([]);

    const r = await tool<{
      verdict: string;
      without: { field: string; needed: boolean }[];
      minimalRequest: { query?: Record<string, unknown>; headers: Record<string, string> };
    }>("builder_try_request", {
      site: "fixture",
      request: endpoint.draft.strategy.request,
      tokens: endpoint.draft.tokens,
      select: { items: { from: "data.items[]", fields: { title: "title" } } },
      tryWithout: ["query:__a", "header:x-page-token"],
    });
    expect(r.verdict).toBe("replayable");
    expect(r.without.map((w) => [w.field, w.needed])).toEqual([
      ["query:__a", false],
      ["header:x-page-token", true],
    ]);
    expect(r.minimalRequest.query).toBeUndefined();
    expect(r.minimalRequest.headers).toEqual({ "x-page-token": "{{tokens.x_page_token}}" });
    const everything = seen.join("\n");
    for (const t of env.fixture.pageTokens()) expect(everything.includes(t)).toBe(false);
  });

  // An API on another host was dropped without a word, so the agent never saw it and drove the UI.
  test("data requests to another origin are named, so the agent can add that origin", async () => {
    await tool("builder_probe_start", { site: "fixture", url: `${env.fixture.origin}/elsewhere` });
    const s = await tool<Summary>("builder_probe_stop", { site: "fixture" });
    expect(s.otherOrigins).toEqual([{ origin: env.fixture.otherOrigin, count: 1 }]);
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

describe("snapshot refs after the page changed", () => {
  const refOf = (snapshot: string, name: string) => {
    const ref = new RegExp(`button "${name}" \\[ref=(e\\d+)\\]`).exec(snapshot)?.[1];
    if (!ref) throw new Error(`no button "${name}" in the snapshot:\n${snapshot}`);
    return `@${ref}`;
  };
  /** Open /products in a probe and return the ref of "Buy 1" from before the page re-renders. */
  const probeThenChange = async (mode: string) => {
    env.fixture.events.length = 0;
    const start = await tool<{ snapshot: string }>("builder_probe_start", {
      site: "fixture",
      url: `${env.fixture.origin}/products?mode=${mode}&at=2500`,
    });
    expect(env.fixture.events).toEqual([]);
    const ref = refOf(start.snapshot, "Buy 1");
    await waitFor(async () => env.fixture.events.includes(`changed:${mode}`));
    return ref;
  };
  const clicks = () => env.fixture.events.filter((e) => e.startsWith("click:"));

  // Regression: a virtualized list reuses its nodes for other items. agent-browser kept the ref
  // on the node, so the click landed on whatever item the node showed by then ("Buy 0").
  test("a ref whose node the page reused for another item clicks the item the snapshot named", async () => {
    const ref = await probeThenChange("rotate");
    await tool("builder_act", { site: "fixture", action: "click", target: { ref } });
    await waitFor(async () => clicks().length > 0);
    expect(clicks()).toEqual(["click:p1"]);
    await tool("builder_probe_stop", { site: "fixture" });
  });

  // Regression: the ref check looked for the snapshot's name only outside shadow roots, so it
  // refused a ref to a field inside one (Reddit's post title) as if the field had left the page.
  test("a ref to a field inside a shadow root fills that field, located by its host", async () => {
    env.fixture.events.length = 0;
    const start = await tool<{ snapshot: string }>("builder_probe_start", {
      site: "fixture",
      url: `${env.fixture.origin}/products`,
    });
    const ref = /textbox "Note" \[ref=(e\d+)\]/.exec(start.snapshot)?.[1];
    if (!ref) throw new Error(`no textbox "Note" in the snapshot:\n${start.snapshot}`);
    const r = await tool<{ locator?: { css: string } }>("builder_act", {
      site: "fixture",
      action: "fill",
      target: { ref: `@${ref}` },
      value: "hello",
    });
    await waitFor(async () => env.fixture.events.includes("note:hello"));
    expect(r.locator).toEqual({ css: "note-box[name='note']" });
    await tool("builder_probe_stop", { site: "fixture" });
  });

  test("a ref whose item left the page fails without clicking another item", async () => {
    const ref = await probeThenChange("shift");
    await expect(
      tool("builder_act", { site: "fixture", action: "click", target: { ref } }),
    ).rejects.toThrow(/Buy 1/);
    // A click we know happened, so the list below would hold the wrong one too.
    await tool("builder_act", {
      site: "fixture",
      action: "click",
      target: { css: "button[data-sku='p4']" },
    });
    await waitFor(async () => clicks().length > 0);
    expect(clicks()).toEqual(["click:p4"]);
    await tool("builder_probe_stop", { site: "fixture" });
  });
});
