import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  type AuthInfo,
  bearerAuthChallengeResponse,
  buildOAuthProtectedResourceMetadata,
  createMcpHandler,
  type EventId,
  type EventStore,
  getOAuthProtectedResourceMetadataUrl,
  hostHeaderValidationResponse,
  isLegacyRequest,
  type JSONRPCMessage,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  OAuthError,
  OAuthErrorCode,
  oauthMetadataResponse,
  originValidationResponse,
  requireBearerAuth,
  type Server,
  type StreamId,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import type { LoginView } from "../auth/login-runs.ts";
import { LoginPages, type ViewerData } from "./login-page.ts";
import { ApprovalCode, AuthorizationServer, OAuthStore } from "./oauth.ts";
import { type App, createApp, type ServeOptions } from "./server.ts";
import type { ToolDef } from "./tooldef.ts";

/**
 * `serve --http`: MCP over Streamable HTTP (revision 2026-07-28, with 2025-era clients served on
 * sessions), protected by OAuth 2.1 from the local authorization server in oauth.ts.
 */
export interface HttpOptions {
  /** Interface to bind (default 127.0.0.1). */
  host?: string;
  /** Port (default 7331; 0 picks a free one). */
  port?: number;
  /** The URL clients use when it differs from http://<host>:<port> (a TLS proxy). Must be https off loopback. */
  publicUrl?: string;
  /** Serve without authorization. Refused unless bound to loopback. */
  noAuth?: boolean;
  /** Where to say what is happening (default stderr). */
  log?: (line: string) => void;
}

export const DEFAULT_HTTP_PORT = 7331;
export const MCP_PATH = "/mcp";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const LEGACY_SESSION_IDLE_MS = 60 * 60_000;
const MAX_LEGACY_SESSIONS = 64;
const MAX_EVENTS_PER_SESSION = 1000;

export interface HttpServer {
  /** The MCP endpoint, e.g. http://127.0.0.1:7331/mcp. */
  url: string;
  close(): Promise<void>;
}

/** Last events of each stream, so a 2025-era client can resume an SSE stream with Last-Event-ID. */
class MemoryEventStore implements EventStore {
  private readonly events: { id: EventId; stream: StreamId; message: JSONRPCMessage }[] = [];
  private n = 0;
  async storeEvent(stream: StreamId, message: JSONRPCMessage): Promise<EventId> {
    const id = `${++this.n}`;
    this.events.push({ id, stream, message });
    if (this.events.length > MAX_EVENTS_PER_SESSION) this.events.shift();
    return id;
  }
  async getStreamIdForEventId(id: EventId): Promise<StreamId | undefined> {
    return this.events.find((e) => e.id === id)?.stream;
  }
  async replayEventsAfter(
    last: EventId,
    { send }: { send: (id: EventId, message: JSONRPCMessage) => Promise<void> },
  ): Promise<StreamId> {
    const i = this.events.findIndex((e) => e.id === last);
    const from = this.events[i];
    if (!from) return "";
    for (const e of this.events.slice(i + 1))
      if (e.stream === from.stream) await send(e.id, e.message);
    return from.stream;
  }
}

interface LegacySession {
  transport: WebStandardStreamableHTTPServerTransport;
  server: Server;
  /** The OAuth client the session was opened by; no one else may use it. */
  clientId?: string;
  lastSeen: number;
}

const rpcError = (status: number, code: number, message: string) =>
  Response.json({ jsonrpc: "2.0", error: { code, message }, id: null }, { status });

const hostname = (h: string) => (h.startsWith("[") ? h : h.includes(":") ? `[${h}]` : h);

/** The tools a JSON-RPC body calls (a 2025-era body may be a batch). */
function calledTools(body: unknown): string[] {
  const msgs = Array.isArray(body) ? body : [body];
  return msgs.flatMap((m) =>
    m && typeof m === "object" && (m as { method?: unknown }).method === "tools/call"
      ? [String((m as { params?: { name?: unknown } }).params?.name ?? "")]
      : [],
  );
}

/** A tool that only reads needs the read scope; anything else needs write. */
function needsWrite(defs: ToolDef[], name: string): boolean {
  return defs.find((t) => t.name === name)?.annotations?.readOnlyHint !== true;
}

export async function serveHttp(o: ServeOptions & HttpOptions = {}): Promise<HttpServer> {
  const log = o.log ?? ((l: string) => console.error(l));
  const bindHost = o.host ?? "127.0.0.1";
  const loopback = LOOPBACK.has(bindHost);
  if (o.noAuth && !loopback)
    throw new Error("--no-auth is only allowed on a loopback address (127.0.0.1, ::1, localhost)");
  const publicUrl = o.publicUrl ? new URL(o.publicUrl) : undefined;
  if (publicUrl && (publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash))
    throw new Error("--public-url is the server's origin only, e.g. https://mcp.example.com");
  if (!loopback && publicUrl?.protocol !== "https:")
    throw new Error(
      "off loopback, OAuth needs https: put a TLS proxy in front and pass --public-url https://…",
    );

  // Off loopback the user is somewhere else: a window on this machine would not reach them.
  const loginView: LoginView = o.loginView ?? (publicUrl || !loopback ? "stream" : "window");
  const app: App = await createApp({ ...o, loginView });
  const name = o.name ?? "mcp-anything";
  const allowedHosts = [...localhostAllowedHostnames(), ...(publicUrl ? [publicUrl.hostname] : [])];
  if (!loopback && !publicUrl) allowedHosts.push(hostname(bindHost));
  const allowedOrigins = [...localhostAllowedOrigins(), ...(publicUrl ? [publicUrl.hostname] : [])];

  // 2026-07-28 clients: one server instance per request; list changes reach them on their
  // subscriptions/listen streams through the handler's event bus.
  const modern = createMcpHandler(() => app.build(), { legacy: "reject" });
  // 2025-era clients: a session each, with a GET stream for server messages and resumable SSE.
  const sessions = new Map<string, LegacySession>();
  app.onToolsChanged(() => {
    modern.notify.toolsChanged();
    for (const s of sessions.values()) void s.server.sendToolListChanged().catch(() => undefined);
  });

  const closeSession = async (id: string) => {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    await s.server.close().catch(() => undefined);
  };
  const sweep = setInterval(() => {
    const cutoff = Date.now() - LEGACY_SESSION_IDLE_MS;
    for (const [id, s] of sessions) if (s.lastSeen < cutoff) void closeSession(id);
  }, 60_000);

  async function legacy(req: Request, auth?: AuthInfo): Promise<Response> {
    const sid = req.headers.get("mcp-session-id");
    const extra = auth ? { authInfo: auth } : {};
    if (sid) {
      const s = sessions.get(sid);
      // Possession of a session id is not authentication: it must be the same client's token.
      if (!s || (s.clientId !== undefined && s.clientId !== auth?.clientId))
        return rpcError(404, -32001, "Session not found");
      s.lastSeen = Date.now();
      return s.transport.handleRequest(req, extra);
    }
    if (req.method !== "POST")
      return rpcError(400, -32000, "Bad Request: Mcp-Session-Id header is required");
    if (sessions.size >= MAX_LEGACY_SESSIONS) {
      const oldest = [...sessions.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0];
      if (oldest) await closeSession(oldest[0]);
    }
    const server = app.build();
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      eventStore: new MemoryEventStore(),
      onsessioninitialized: (id) => {
        sessions.set(id, {
          transport,
          server,
          ...(auth ? { clientId: auth.clientId } : {}),
          lastSeen: Date.now(),
        });
      },
      onsessionclosed: (id) => void closeSession(id),
    });
    await server.connect(transport);
    const res = await transport.handleRequest(req, extra);
    if (!transport.sessionId) await server.close().catch(() => undefined);
    return res;
  }

  const announce = (code: string, rotated: boolean) =>
    log(
      rotated
        ? `Too many wrong approval codes: the new approval code is ${code}`
        : `Approval code for new MCP clients: ${code} (enter it on the consent page in your browser)`,
    );
  // On this computer only, allowing a client on the consent page is enough. A server that others can
  // reach, or that streams its login browser, asks for a code only its owner can see. The same code
  // unlocks a streamed login page.
  const needsCode = !loopback || publicUrl !== undefined || loginView === "stream";
  const approval = o.noAuth
    ? loginView === "stream"
      ? new ApprovalCode((code, rotated) =>
          log(
            rotated
              ? `Too many wrong approval codes: the new approval code is ${code}`
              : `Approval code for login pages: ${code}`,
          ),
        )
      : undefined
    : needsCode
      ? new ApprovalCode(announce)
      : undefined;
  const pages = new LoginPages(app.rt.logins, loginView === "stream" ? approval : undefined);
  // A site package is for one site, so connecting to it includes logging in there.
  const siteLogin = (issuer: string) => {
    const m = o.siteDir ? app.rt.store.sites[0]?.manifest : undefined;
    return m?.auth?.required ? pages.siteLogin(m, issuer) : undefined;
  };
  const as = o.noAuth
    ? undefined
    : new AuthorizationServer({
        store: new OAuthStore(join(app.rt.paths.home, "oauth", `${name}.json`)),
        ...(approval ? { approval } : {}),
        siteLogin,
        serverName: name,
      });

  /** The origin clients reach this server at: --public-url, else the (validated) Host header. */
  const originOf = (req: Request) =>
    publicUrl ? publicUrl.origin : `http://${req.headers.get("host") ?? `127.0.0.1:${port}`}`;

  const withCors = (req: Request, res: Response): Response => {
    const origin = req.headers.get("origin");
    if (!origin || res.headers.has("Access-Control-Allow-Origin")) return res;
    const out = new Response(res.body, res);
    out.headers.set("Access-Control-Allow-Origin", origin);
    out.headers.set("Vary", "Origin");
    out.headers.set(
      "Access-Control-Expose-Headers",
      "Mcp-Session-Id, Mcp-Protocol-Version, WWW-Authenticate",
    );
    return out;
  };

  async function route(req: Request, srv: Bun.Server<ViewerData>): Promise<Response | undefined> {
    const url = new URL(req.url);
    // DNS rebinding: only our own host names, and browsers only from allowed origins.
    const rejected =
      hostHeaderValidationResponse(req, allowedHosts) ??
      originValidationResponse(req, allowedOrigins);
    if (rejected) return rejected;
    if (req.method === "OPTIONS")
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": req.headers.get("origin") ?? "*",
          "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
          "Access-Control-Allow-Headers":
            "Authorization, Content-Type, Accept, Last-Event-ID, Mcp-Session-Id, Mcp-Protocol-Version, Mcp-Method, Mcp-Name",
          "Access-Control-Max-Age": "600",
          Vary: "Origin",
        },
      });

    const issuer = originOf(req);
    if (url.pathname.startsWith("/login/")) return pages.handle(req, srv, issuer);
    const resource = new URL(`${issuer}${MCP_PATH}`);
    if (as) {
      const meta = {
        oauthMetadata: as.metadata(issuer),
        resourceServerUrl: resource,
        scopesSupported: ["read", "write"],
        resourceName: name,
      };
      const doc = oauthMetadataResponse(req, meta);
      if (doc) return doc;
      if (url.pathname === "/.well-known/oauth-protected-resource" && req.method === "GET")
        return Response.json(buildOAuthProtectedResourceMetadata(meta), {
          headers: { "Access-Control-Allow-Origin": "*" },
        });
      const handled = await as.handle(req, issuer, resource.href);
      if (handled) return handled;
    }
    if (url.pathname !== MCP_PATH) return new Response("Not found", { status: 404 });

    let auth: AuthInfo | undefined;
    if (as) {
      const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resource);
      const gate = requireBearerAuth({
        verifier: as.verifier,
        requiredScopes: ["read"],
        resourceMetadataUrl,
        expectedResource: resource,
      });
      const r = await gate(req);
      if (r instanceof Response) return r;
      auth = r;
      // Step-up: a call to a tool that is not read-only needs the write scope.
      if (req.method === "POST" && !auth.scopes.includes("write")) {
        const body = await req
          .clone()
          .json()
          .catch(() => undefined);
        const names = calledTools(body);
        if (names.length) {
          const defs = await app.tools();
          const writing = names.find((n) => needsWrite(defs, n));
          if (writing)
            return bearerAuthChallengeResponse(
              new OAuthError(
                OAuthErrorCode.InsufficientScope,
                `${writing} acts for the user; it needs the write scope`,
              ),
              { requiredScopes: ["read", "write"], resourceMetadataUrl },
            );
        }
      }
    }
    if (await isLegacyRequest(req)) return legacy(req, auth);
    return modern.fetch(req, auth ? { authInfo: auth } : {});
  }

  const server = Bun.serve<ViewerData>({
    hostname: bindHost,
    port: o.port ?? DEFAULT_HTTP_PORT,
    // SSE streams stay open for as long as the client listens.
    idleTimeout: 0,
    async fetch(req, srv) {
      const res = await route(req, srv);
      // undefined: the request became a login viewer's WebSocket.
      return res && withCors(req, res);
    },
    websocket: pages.websocket,
    error(e) {
      log(`mcp-anything http: ${e.message}`);
      return rpcError(500, -32603, "Internal error");
    },
  });
  const port = server.port;
  const origin = publicUrl?.origin ?? `http://${hostname(bindHost)}:${port}`;
  const url = `${origin}${MCP_PATH}`;
  app.rt.logins.base = async () => origin;

  let closed = false;
  return {
    url,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(sweep);
      await modern.close().catch(() => undefined);
      for (const id of [...sessions.keys()]) await closeSession(id);
      await server.stop(true);
      await app.close();
    },
  };
}
