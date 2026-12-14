import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import { type E2E, makeE2E, waitFor } from "./e2e-env.ts";
import { fixtureManifest } from "./helpers.ts";
import { authorize, connect, type Running, startHttp } from "./http-env.ts";
import { cli } from "./mcp-client.ts";

// A remote user: the server streams its login browser into the login link's page.
let env: E2E;
let s: Running;
let token: string;
const clients: Client[] = [];

type Result = { isError?: boolean; content: { text: string }[]; structuredContent?: unknown };

beforeAll(async () => {
  env = await makeE2E();
  const dir = join(env.paths.sites, "fixture");
  await mkdir(dir, { recursive: true });
  await Bun.write(
    join(dir, "manifest.json"),
    JSON.stringify(await fixtureManifest(env.fixture.origin), null, 2),
  );
  expect((await cli(env.paths.home, ["trust", "fixture", "--yes"])).code).toBe(0);
  s = await startHttp(env.paths.home, ["--all", "--login-view", "stream"]);
  token = (await authorize(s, "read write")).access;
});
afterAll(async () => {
  for (const c of clients) await c.close().catch(() => undefined);
  await s?.stop();
  await env?.cleanup();
});

/** A client that can open URLs for its user; `onUrl` plays the user. */
async function urlClient(
  onUrl: (url: string) => Promise<void>,
): Promise<{ c: Client; asked: string[] }> {
  const asked: string[] = [];
  const c = await connect(
    s,
    token,
    "modern",
    (client) =>
      client.setRequestHandler("elicitation/create", async (req) => {
        const url = (req.params as { url?: string }).url ?? "";
        asked.push(url);
        await onUrl(url);
        return { action: "accept" };
      }),
    { elicitation: { url: {} } },
  );
  clients.push(c);
  return { c, asked };
}

/** Whether a WebSocket to the URL opens with these headers. */
function wsOpens(url: string, headers: Record<string, string>): Promise<boolean> {
  return new Promise((res) => {
    const ws = new WebSocket(url, { headers } as unknown as string[]);
    ws.onopen = () => {
      ws.close();
      res(true);
    };
    ws.onerror = () => res(false);
    ws.onclose = () => res(false);
  });
}

/** Type the approval code, then log in by sending keys to the streamed login page. */
async function logInThroughLink(url: string, user: string): Promise<void> {
  const unlock = await fetch(url, {
    method: "POST",
    headers: { Origin: s.base },
    body: new URLSearchParams({ code: s.approvalCode() }),
    redirect: "manual",
  });
  expect(unlock.status).toBe(303);
  const viewer = (unlock.headers.get("set-cookie") ?? "").split(";")[0] as string;
  expect(await (await fetch(url, { headers: { Cookie: viewer } })).text()).toContain('id="screen"');
  const ws = new WebSocket(`${url.replace(/^http/, "ws")}/ws`, {
    headers: { Origin: s.base, Cookie: viewer },
  } as unknown as string[]);
  let frames = 0;
  let done: { ok: boolean } | undefined;
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as { type: string; ok: boolean };
    if (m.type === "frame") frames++;
    if (m.type === "done") done = m;
  };
  await waitFor(async () => frames > 0);
  const key = (k: string, code: string, text?: string) => {
    ws.send(JSON.stringify({ type: "input_keyboard", eventType: "keyDown", key: k, code, text }));
    ws.send(JSON.stringify({ type: "input_keyboard", eventType: "keyUp", key: k, code }));
  };
  const type = (t: string) => {
    for (const ch of t) key(ch, "", ch);
  };
  key("Tab", "Tab");
  type(user);
  key("Tab", "Tab");
  type("pw");
  key("Enter", "Enter", "\r");
  await waitFor(async () => done?.ok === true);
}

describe("login links", () => {
  test("a login link shows nothing without the approval code, and a forged ticket or a foreign page gets nowhere", async () => {
    const plain = await connect(s, token, "modern");
    clients.push(plain);
    const r = (await plain.callTool({
      name: "fixture_search_notes",
      arguments: { query: "bun" },
    })) as Result;
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toStartWith("LOGIN_REQUIRED");
    const url = (r.content[0]?.text.match(/http:\/\/\S+\/login\/[\w-]+/) ?? [])[0] ?? "";
    expect(url).toStartWith(`${s.base}/login/`);

    expect((await fetch(`${s.base}/login/forged-ticket`)).status).toBe(404);
    const page = await fetch(url);
    expect(page.status).toBe(200);
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(await page.text()).not.toContain('id="screen"');
    const ws = `${url.replace(/^http/, "ws")}/ws`;
    expect(await wsOpens(ws, { Origin: s.base })).toBe(false);

    const wrong = await fetch(url, {
      method: "POST",
      headers: { Origin: s.base },
      body: new URLSearchParams({ code: "WRNG-C0DE" }),
      redirect: "manual",
    });
    expect(wrong.status).toBe(403);
    expect(wrong.headers.get("set-cookie")).toBeNull();
    const foreign = await fetch(url, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
      body: new URLSearchParams({ code: s.approvalCode() }),
      redirect: "manual",
    });
    expect(foreign.status).toBe(403);
  });

  test("a remote user logs in through the link and the tool call that needed it returns its result", async () => {
    const { c, asked } = await urlClient((url) => logInThroughLink(url, "alice"));
    const r = (await c.callTool({
      name: "fixture_search_notes",
      arguments: { query: "bun" },
    })) as Result;
    expect(asked).toHaveLength(1);
    expect(asked[0]).toStartWith(`${s.base}/login/`);
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as { items: unknown[] }).items).toHaveLength(2);
    const sites = (await c.callTool({ name: "mcpa_sites", arguments: {} })).structuredContent as {
      sites: { id: string; login: unknown }[];
    };
    expect(JSON.stringify(sites.sites.find((x) => x.id === "fixture"))).toContain("alice");
  });

  test("a write that reached the site before its session ended is not run again after login", async () => {
    const { c, asked } = await urlClient((url) => logInThroughLink(url, "alice"));
    // Logged in first (through the link if needed), so the write itself sees a live session.
    expect(
      (await c.callTool({ name: "fixture_search_notes", arguments: { query: "bun" } })).isError,
    ).toBeFalsy();
    const before = asked.length;
    env.fixture.flags.expireAfterWrite = true;
    try {
      const r = (await c.callTool({
        name: "fixture_create_note",
        arguments: { title: "once only", body: "x" },
      })) as Result;
      expect(r.isError).toBe(true);
      expect(r.content[0]?.text).toStartWith("SESSION_EXPIRED");
      expect(r.content[0]?.text).toContain("check with a read tool");
      expect(r.content[0]?.text).toContain(`${s.base}/login/`);
    } finally {
      env.fixture.flags.expireAfterWrite = false;
    }
    expect(asked).toHaveLength(before);
    expect(env.fixture.writes.filter((w) => w.title === "once only")).toHaveLength(1);
  });
});
