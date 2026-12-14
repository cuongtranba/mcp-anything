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

export async function startHttp(home: string, args: string[] = []): Promise<Running> {
  const proc = Bun.spawn(["bun", CLI, "serve", "--http", "--port", "0", ...args], {
    env: { ...process.env, MCPA_HOME: home, MCPA_STATE_KEY: TEST_KEY },
    stdout: "ignore",
    stderr: "pipe",
    stdin: "ignore",
  });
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
  const mcp = (urlLine as string).slice((urlLine as string).indexOf("http://")).trim();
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

/** Register a client and run the authorization code flow the way an MCP client and its user would. */
export async function authorize(
  s: Running,
  scope: string,
  code = s.approvalCode(),
): Promise<{ clientId: string; access: string; refresh: string; scope: string }> {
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
  const consent = (html.match(/name="consent" value="([^"]+)"/) ?? [])[1] ?? "";
  const approved = await fetch(`${s.base}/authorize`, {
    method: "POST",
    body: new URLSearchParams({ consent, code, decision: "approve" }),
    redirect: "manual",
  });
  expect(approved.status).toBe(302);
  const back = new URL(approved.headers.get("location") ?? "");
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
