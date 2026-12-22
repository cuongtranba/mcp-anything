import { expect } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import {
  Client,
  type ClientCapabilities,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { TEST_KEY, waitFor } from "./e2e-env.ts";
import { CLI } from "./mcp-client.ts";

/** `mcp-anything serve --http` as a real subprocess, with the lines it prints on stderr. */
export interface Running {
  base: string;
  mcp: string;
  lines: string[];
  approvalCode(): string;
  stop(): Promise<void>;
}

/** `bin` is the command to run: mcp-anything's own, or a site package's. */
export async function startHttp(
  home: string,
  args: string[] = [],
  bin: string = CLI,
): Promise<Running> {
  const proc = Bun.spawn(
    ["bun", bin, "serve", "--http", ...(args.includes("--port") ? [] : ["--port", "0"]), ...args],
    {
      env: { ...process.env, MCPA_HOME: home, MCPA_STATE_KEY: TEST_KEY },
      stdout: "ignore",
      stderr: "pipe",
      stdin: "ignore",
    },
  );
  const lines: string[] = [];
  void (async () => {
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of proc.stderr) {
      buf += dec.decode(chunk);
      const parts = buf.split("\n");
      buf = parts.pop() ?? "";
      lines.push(...parts);
    }
  })();
  const urlLine = await waitFor(async () => lines.find((l) => l.includes("serving MCP over HTTP")));
  const mcp = ((urlLine as string).match(/https?:\/\/\S+/) ?? [""])[0];
  return {
    base: new URL(mcp).origin,
    mcp,
    lines,
    approvalCode() {
      const l = lines.findLast((x) => /approval code.*[A-Z0-9]{4}-[A-Z0-9]{4}/i.test(x));
      return (l?.match(/[A-Z0-9]{4}-[A-Z0-9]{4}/) ?? [""])[0];
    },
    async stop() {
      proc.kill("SIGTERM");
      await proc.exited;
    },
  };
}

export const REDIRECT = "http://127.0.0.1:53682/callback";

export interface Tokens {
  clientId: string;
  access: string;
  refresh: string;
  scope: string;
}

/** Register a client, open its consent page and press Allow. `exchange` turns the callback into tokens. */
export async function consent(
  s: Running,
  scope: string,
  code = s.approvalCode(),
): Promise<{ html: string; answer: Response; exchange(callback: string): Promise<Tokens> }> {
  const reg = await fetch(`${s.base}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Test client", redirect_uris: [REDIRECT] }),
  });
  expect(reg.status).toBe(201);
  const { client_id: clientId } = (await reg.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st4te",
    scope,
    resource: s.mcp,
  });
  const page = await fetch(`${s.base}/authorize?${q}`);
  expect(page.status).toBe(200);
  expect(page.headers.get("x-frame-options")).toBe("DENY");
  const html = await page.text();
  expect(html).toContain("Test client");
  const id = (html.match(/name="consent" value="([^"]+)"/) ?? [])[1] ?? "";
  const answer = await fetch(`${s.base}/authorize`, {
    method: "POST",
    body: new URLSearchParams({ consent: id, code, decision: "approve" }),
    redirect: "manual",
  });
  const exchange = (callback: string) => redeem(s, clientId, verifier, callback);
  return { html, answer, exchange };
}

async function redeem(
  s: Running,
  clientId: string,
  verifier: string,
  callback: string,
): Promise<Tokens> {
  const back = new URL(callback);
  expect(back.searchParams.get("state")).toBe("st4te");
  expect(back.searchParams.get("iss")).toBe(s.base);
  const tok = await fetch(`${s.base}/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: back.searchParams.get("code") ?? "",
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      resource: s.mcp,
    }),
  });
  expect(tok.status).toBe(200);
  const t = (await tok.json()) as { access_token: string; refresh_token: string; scope: string };
  return { clientId, access: t.access_token, refresh: t.refresh_token, scope: t.scope };
}

/** Run the authorization code flow the way an MCP client and its user would. */
export async function authorize(
  s: Running,
  scope: string,
  code = s.approvalCode(),
): Promise<Tokens> {
  const { answer, exchange } = await consent(s, scope, code);
  expect(answer.status).toBe(302);
  return exchange(answer.headers.get("location") ?? "");
}

/** Log in to the fixture by sending keys to its login page, streamed behind a login link. */
export async function typeLogin(
  s: Running,
  url: string,
  viewer: string,
  user: string,
): Promise<void> {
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

export async function connect(
  s: Running,
  token: string,
  era: "modern" | "legacy",
  setup: (c: Client) => void = () => {},
  capabilities: ClientCapabilities = {},
): Promise<Client> {
  const client = new Client(
    { name: "mcpa-http-test", version: "0.0.0" },
    {
      capabilities,
      ...(era === "modern" ? { versionNegotiation: { mode: { pin: "2026-07-28" as const } } } : {}),
    },
  );
  setup(client);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(s.mcp), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}
