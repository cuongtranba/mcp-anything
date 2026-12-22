import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { AgentBrowser, ensureHome, namespaceFor, pathsFor } from "../src/index.ts";
import { TEST_KEY, waitFor } from "./e2e-env.ts";
import { fixtureManifest } from "./helpers.ts";
import { authorize, connect, consent, type Running, startHttp } from "./http-env.ts";
import { cli } from "./mcp-client.ts";

let home: string;
let s: Running;
const clients: Client[] = [];

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "mcpa-http-"));
  s = await startHttp(home);
});
afterAll(async () => {
  for (const c of clients) await c.close().catch(() => undefined);
  await s?.stop();
  await rm(home, { recursive: true, force: true });
});

describe("serve --http", () => {
  test("a request without a token gets 401 with a challenge that leads to the local authorization server", async () => {
    const res = await fetch(s.mcp, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toStartWith("Bearer ");
    const prmUrl = (challenge.match(/resource_metadata="([^"]+)"/) ?? [])[1] ?? "";
    expect(prmUrl).toBe(`${s.base}/.well-known/oauth-protected-resource/mcp`);
    const prm = (await (await fetch(prmUrl)).json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prm.resource).toBe(s.mcp);
    expect(prm.authorization_servers).toEqual([s.base]);
    const as = (await (
      await fetch(`${s.base}/.well-known/oauth-authorization-server`)
    ).json()) as Record<string, unknown>;
    expect(as.issuer).toBe(s.base);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.client_id_metadata_document_supported).toBe(true);
  });

  test("a web page from another origin, or a rebound host name, is refused", async () => {
    const evil = await fetch(s.mcp, {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body: "{}",
    });
    expect(evil.status).toBe(403);
    const rebound = await fetch(s.mcp, { headers: { Host: "attacker.example" } });
    expect(rebound.status).toBe(403);
  });

  test("a server with a public URL gives no access without the approval code it printed", async () => {
    const free = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
    const port = free.port;
    await free.stop(true);
    const args = ["--public-url", "https://mcp.example.com", "--login-view", "window"];
    const started = await startHttp(home, [...args, "--port", String(port)]);
    try {
      const pub = { ...started, base: `http://127.0.0.1:${port}` };
      expect(pub.approvalCode()).not.toBe("");
      const { answer } = await consent(pub, "read", "WRNG-C0DE");
      expect(answer.headers.get("location")).toBeNull();
      expect(await answer.text()).toContain("approval code is wrong");
    } finally {
      await started.stop();
    }
  });

  // Regression: the consent page sent Referrer-Policy: no-referrer, so a real browser posted the
  // approval with Origin: null and the server's origin check refused it.
  test("a user approves a client in a real browser and the client gets its code back", async () => {
    const got: URL[] = [];
    const callback = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        got.push(new URL(req.url));
        return new Response("ok");
      },
    });
    const redirect = `http://127.0.0.1:${callback.port}/callback`;
    const paths = pathsFor(home);
    await ensureHome(paths);
    const browser = new AgentBrowser({
      configPath: paths.agentBrowserConfig,
      key: TEST_KEY,
      namespace: namespaceFor(home),
      cwd: home,
    });
    const session = "http-consent";
    try {
      const reg = await fetch(`${s.base}/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_name: "Browser client", redirect_uris: [redirect] }),
      });
      const { client_id } = (await reg.json()) as { client_id: string };
      const q = new URLSearchParams({
        response_type: "code",
        client_id,
        redirect_uri: redirect,
        code_challenge: createHash("sha256").update("v".repeat(43)).digest("base64url"),
        code_challenge_method: "S256",
        state: "br0wser",
        scope: "read",
        resource: s.mcp,
      });
      await browser.cmd(session, ["open", `${s.base}/authorize?${q}`]);
      await browser.cmd(session, ["click", "button[value=approve]"]);
      const back = (await waitFor(async () => got[0])) as URL;
      expect(back.searchParams.get("state")).toBe("br0wser");
      expect(back.searchParams.get("code")).toBeTruthy();
    } finally {
      await browser.close(session);
      callback.stop(true);
    }
  });

  test("an approved client lists and calls tools over 2026-07-28 and over 2025-era sessions", async () => {
    const t = await authorize(s, "read");
    expect(t.scope).toBe("read");
    for (const era of ["modern", "legacy"] as const) {
      const c = await connect(s, t.access, era);
      clients.push(c);
      const names = (await c.listTools()).tools.map((x) => x.name);
      expect(names).toContain("mcpa_sites");
      const r = await c.callTool({ name: "mcpa_sites", arguments: {} });
      expect(r.isError).toBeFalsy();
    }
  });

  test("a read token calling a tool that acts for the user gets 403 insufficient_scope naming write", async () => {
    const t = await authorize(s, "read");
    const res = await fetch(s.mcp, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${t.access}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "mcpa_logout", arguments: { site: "nothing" } },
      }),
    });
    expect(res.status).toBe(403);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('scope="read write"');
  });

  test("tool list changes reach a listening 2026-07-28 client and a 2025-era session", async () => {
    const t = await authorize(s, "read write");
    expect(t.scope).toBe("read write");
    const modern = await connect(s, t.access, "modern");
    const legacy = await connect(s, t.access, "legacy");
    clients.push(modern, legacy);
    let modernSaw = 0;
    let legacySaw = 0;
    modern.setNotificationHandler("notifications/tools/list_changed", async () => {
      modernSaw++;
    });
    legacy.setNotificationHandler("notifications/tools/list_changed", async () => {
      legacySaw++;
    });
    const sub = await modern.listen({ toolsListChanged: true });
    // A 2025-era client opens its GET stream for server messages on its own after initialize, so
    // write until both have heard (each write is a list change).
    const manifest = await fixtureManifest("http://127.0.0.1:9");
    await waitFor(async () => {
      const w = await modern.callTool({ name: "builder_write", arguments: { manifest } });
      expect(w.isError).toBeFalsy();
      return waitFor(async () => modernSaw > 0 && legacySaw > 0, 1000);
    });
    await sub.close();
  });

  test("refresh tokens rotate, and replaying a spent one revokes the whole grant", async () => {
    const t = await authorize(s, "read");
    const refresh = (token: string) =>
      fetch(`${s.base}/token`, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: token,
          client_id: t.clientId,
        }),
      });
    const r1 = await refresh(t.refresh);
    expect(r1.status).toBe(200);
    const next = (await r1.json()) as { access_token: string; refresh_token: string };
    expect(next.refresh_token).not.toBe(t.refresh);
    expect((await refresh(t.refresh)).status).toBe(400);
    const c = new Client({ name: "x", version: "0" });
    await expect(
      c.connect(
        new StreamableHTTPClientTransport(new URL(s.mcp), {
          requestInit: { headers: { Authorization: `Bearer ${next.access_token}` } },
        }),
      ),
    ).rejects.toThrow();
  });

  test("clients revoke all ends every approved client's access", async () => {
    const t = await authorize(s, "read");
    const r = await cli(home, ["clients", "revoke", "all"]);
    expect(r.code).toBe(0);
    const res = await fetch(s.mcp, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${t.access}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });

  test("off loopback it refuses to run without authorization or without https", async () => {
    const noAuth = await cli(home, ["serve", "--http", "--host", "0.0.0.0", "--no-auth"]);
    expect(noAuth.code).toBe(1);
    expect(noAuth.out).toContain("--no-auth is only allowed on a loopback address");
    const plain = await cli(home, [
      "serve",
      "--http",
      "--host",
      "0.0.0.0",
      "--public-url",
      "http://mcp.example.com",
    ]);
    expect(plain.code).toBe(1);
    expect(plain.out).toContain("https");
  });
});
