import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type AuthInfo,
  OAuthError,
  OAuthErrorCode,
  type OAuthMetadata,
  type OAuthTokenVerifier,
} from "@modelcontextprotocol/server";
import type { LoginRun, LoginView } from "../auth/login-runs.ts";

/**
 * The local OAuth 2.1 authorization server behind `serve --http` (MCP authorization, revision
 * 2026-07-28): authorization code with PKCE S256 only, Client ID Metadata Documents and dynamic
 * client registration, a consent page the user approves (with the approval code the server printed,
 * when the server can be reached from elsewhere), the site's own login behind it for a site package,
 * opaque tokens bound to the MCP endpoint (RFC 8707), and refresh tokens that rotate on every use.
 * Only sha256 hashes of tokens are stored.
 */

export const SCOPES = {
  read: "Use read-only tools: search and read through your logged-in sessions.",
  write:
    "Use tools that act for you: post, comment, delete, open login windows, run evals and build sites.",
} as const;
export type Scope = keyof typeof SCOPES;

const ACCESS_TTL_S = 3600;
const REFRESH_TTL_S = 30 * 86_400;
const CODE_TTL_MS = 5 * 60_000;
const CONSENT_TTL_MS = 10 * 60_000;
const CIMD_TTL_MS = 5 * 60_000;
const CIMD_MAX_BYTES = 64 * 1024;
const MAX_CLIENTS = 200;
const MAX_APPROVAL_FAILURES = 5;
const LOGGED_IN_PATH = "/authorize/logged-in";

export interface ClientRecord {
  client_id: string;
  client_name?: string;
  redirect_uris: string[];
  client_id_issued_at: number;
}

export interface TokenRecord {
  kind: "access" | "refresh";
  clientId: string;
  scopes: Scope[];
  /** The MCP endpoint the token is for (its audience). */
  resource: string;
  /** Seconds since the epoch. */
  expiresAt: number;
  /** Every token descended from one authorization code; reuse of a spent one revokes them all. */
  family: string;
  /** A refresh token already exchanged for a new one. */
  rotated?: boolean;
}

interface StoreData {
  clients: Record<string, ClientRecord>;
  tokens: Record<string, TokenRecord>;
}

const now = () => Math.floor(Date.now() / 1000);
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const random = (bytes = 32) => randomBytes(bytes).toString("base64url");

/** Registered clients and token hashes, in one 0600 JSON file per server. Re-read when it changes on disk. */
export class OAuthStore {
  private data: StoreData = { clients: {}, tokens: {} };
  private mtime = -1;
  constructor(readonly path: string) {}

  private async load(): Promise<StoreData> {
    const s = await stat(this.path).catch(() => undefined);
    const m = s?.mtimeMs ?? 0;
    if (m !== this.mtime) {
      this.mtime = m;
      this.data = s
        ? ((await Bun.file(this.path).json()) as StoreData)
        : { clients: {}, tokens: {} };
    }
    return this.data;
  }

  private async save(): Promise<void> {
    const t = now();
    for (const [h, rec] of Object.entries(this.data.tokens))
      if (rec.expiresAt < t) delete this.data.tokens[h];
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${process.pid}.tmp`;
    await Bun.write(tmp, `${JSON.stringify(this.data, null, 2)}\n`);
    await chmod(tmp, 0o600);
    await rename(tmp, this.path);
    this.mtime = (await stat(this.path)).mtimeMs;
  }

  async client(id: string): Promise<ClientRecord | undefined> {
    return (await this.load()).clients[id];
  }

  async clients(): Promise<(ClientRecord & { liveTokens: number })[]> {
    const d = await this.load();
    const t = now();
    return Object.values(d.clients).map((c) => ({
      ...c,
      liveTokens: Object.values(d.tokens).filter(
        (r) => r.clientId === c.client_id && !r.rotated && r.expiresAt >= t,
      ).length,
    }));
  }

  async register(c: ClientRecord): Promise<void> {
    const d = await this.load();
    const ids = Object.keys(d.clients);
    if (ids.length >= MAX_CLIENTS) {
      // Make room by forgetting the oldest clients that hold no token.
      const live = new Set(Object.values(d.tokens).map((r) => r.clientId));
      const idle = Object.values(d.clients)
        .filter((x) => !live.has(x.client_id))
        .sort((a, b) => a.client_id_issued_at - b.client_id_issued_at);
      for (const x of idle.slice(0, ids.length - MAX_CLIENTS + 1)) delete d.clients[x.client_id];
      if (Object.keys(d.clients).length >= MAX_CLIENTS)
        throw new OAuthError(
          OAuthErrorCode.InvalidRequest,
          "too many registered clients; revoke some with the clients command",
        );
    }
    d.clients[c.client_id] = c;
    await this.save();
  }

  async issue(
    kind: TokenRecord["kind"],
    rec: Omit<TokenRecord, "kind" | "expiresAt">,
  ): Promise<{ token: string; expiresIn: number }> {
    const d = await this.load();
    const token = `mcpa_${kind === "access" ? "at" : "rt"}_${random()}`;
    const expiresIn = kind === "access" ? ACCESS_TTL_S : REFRESH_TTL_S;
    d.tokens[hash(token)] = { ...rec, kind, expiresAt: now() + expiresIn };
    await this.save();
    return { token, expiresIn };
  }

  async lookup(token: string): Promise<TokenRecord | undefined> {
    const rec = (await this.load()).tokens[hash(token)];
    return rec && rec.expiresAt >= now() ? rec : undefined;
  }

  async markRotated(token: string): Promise<void> {
    const rec = (await this.load()).tokens[hash(token)];
    if (rec) {
      rec.rotated = true;
      await this.save();
    }
  }

  async revoke(token: string): Promise<void> {
    const d = await this.load();
    const rec = d.tokens[hash(token)];
    if (rec) await this.revokeFamily(rec.family);
  }

  async revokeFamily(family: string): Promise<void> {
    const d = await this.load();
    for (const [h, r] of Object.entries(d.tokens)) if (r.family === family) delete d.tokens[h];
    await this.save();
  }

  /** Forget a client and every token it holds ("all": every client). Returns how many were removed. */
  async revokeClient(clientId: string | "all"): Promise<number> {
    const d = await this.load();
    const ids = clientId === "all" ? Object.keys(d.clients) : [clientId];
    let n = 0;
    for (const id of ids) {
      if (d.clients[id]) n++;
      delete d.clients[id];
      for (const [h, r] of Object.entries(d.tokens)) if (r.clientId === id) delete d.tokens[h];
    }
    await this.save();
    return n;
  }
}

/**
 * The code the user types on the consent page to approve a new client. It is printed only where
 * the server runs, so approving proves the user controls that server. It changes after
 * ${MAX_APPROVAL_FAILURES} wrong tries.
 */
export class ApprovalCode {
  private value = "";
  private failures = 0;
  constructor(private readonly announce: (code: string, rotated: boolean) => void) {
    this.rotate(false);
  }

  private rotate(rotated: boolean): void {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = randomBytes(8);
    const chars = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
    this.value = `${chars.slice(0, 4)}-${chars.slice(4)}`;
    this.failures = 0;
    this.announce(this.value, rotated);
  }

  check(input: string): boolean {
    const norm = (s: string) => Buffer.from(s.toUpperCase().replace(/[^A-Z0-9]/g, ""));
    const a = norm(input);
    const b = norm(this.value);
    const ok = a.length === b.length && timingSafeEqual(a, b);
    if (ok) this.failures = 0;
    else if (++this.failures >= MAX_APPROVAL_FAILURES) this.rotate(true);
    return ok;
  }
}

interface Client {
  id: string;
  name: string;
  redirectUris: string[];
  /** Identified by a metadata document at an https URL rather than by registration. */
  metadataDocument: boolean;
}

/** The login of the site this server is for, run between the user's approval and the client's code. */
export interface SiteLogin {
  /** Shown on the consent page, e.g. "Facebook". */
  siteName: string;
  /** Whether the login happens in a window on this computer or in the user's own browser tab. */
  view: LoginView;
  /** Send the user to the login; its page goes to `returnTo` when `run` is over. */
  start(returnTo: string): Promise<{ run: LoginRun; response: Response }>;
}

interface Pending {
  client: Client;
  redirectUri: string;
  state?: string;
  challenge: string;
  scopes: Scope[];
  resource: string;
  issuer: string;
  expires: number;
  /** Set once the user approved and was sent to log in to the site. */
  login?: LoginRun;
}

interface IssuedCode extends Omit<Pending, "state" | "issuer" | "client" | "login"> {
  clientId: string;
  /** Set once the code was exchanged: the family of tokens it produced. */
  spentFamily?: string;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const LOOPBACK_IPS = new Set(["127.0.0.1", "[::1]"]);

/** A redirect URI a client may register: https, or http on the loopback interface; no fragment. */
export function validRedirectUri(u: string): boolean {
  if (!URL.canParse(u)) return false;
  const url = new URL(u);
  if (url.hash) return false;
  return (
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
  );
}

/** Exact match, except that a loopback IP literal may use any port (OAuth 2.1 §8.4.2, RFC 8252 §7.3). */
function redirectMatches(registered: string, given: string): boolean {
  if (registered === given) return true;
  if (!URL.canParse(registered) || !URL.canParse(given)) return false;
  const a = new URL(registered);
  const b = new URL(given);
  if (a.protocol !== "http:" || b.protocol !== "http:" || !LOOPBACK_IPS.has(a.hostname))
    return false;
  return (
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search &&
    a.username === b.username &&
    b.username === "" &&
    b.password === ""
  );
}

/** Canonical form of a resource URI for comparison: no fragment, no trailing slash. */
export function canonicalResource(u: string): string | undefined {
  if (!URL.canParse(u)) return undefined;
  const url = new URL(u);
  url.hash = "";
  return url.href.replace(/\/$/, "");
}

/** Requested scopes, with write implying read. undefined: an unknown scope. */
function parseScopes(s: string | null | undefined): Scope[] | undefined {
  const words = (s ?? "").split(" ").filter(Boolean);
  if (words.some((w) => !(w in SCOPES))) return undefined;
  return words.includes("write") ? ["read", "write"] : ["read"];
}

/** Hosts a Client ID Metadata Document is never fetched from (SSRF). */
function privateHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  return h.includes(":") && (h === "::1" || /^f[cd]/.test(h) || h.startsWith("fe80"));
}

export const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );

export const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  // Not no-referrer: with it, browsers post the consent form with Origin: null, which the
  // origin check refuses. same-origin still sends nothing to other sites.
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

const jsonHeaders = { "Content-Type": "application/json", "Cache-Control": "no-store" };

function oauthJson(status: number, error: string, description: string): Response {
  return Response.json({ error, error_description: description }, { status, headers: jsonHeaders });
}

export interface AuthorizationServerOptions {
  store: OAuthStore;
  /** Asked for on the consent page when set: the server can be reached from other machines. */
  approval?: ApprovalCode;
  /** The site the user logs in to while approving a client; undefined when there is none. */
  siteLogin?: (issuer: string) => SiteLogin | undefined;
  /** Shown on the consent page, e.g. "mcp-reddit". */
  serverName: string;
}

export class AuthorizationServer {
  private readonly pending = new Map<string, Pending>();
  private readonly codes = new Map<string, IssuedCode>();
  private readonly documents = new Map<string, { client: Client; expires: number }>();

  constructor(private readonly o: AuthorizationServerOptions) {}

  /** RFC 8414 metadata for the issuer (the server's base URL). */
  metadata(issuer: string): OAuthMetadata {
    return {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      registration_endpoint: `${issuer}/register`,
      revocation_endpoint: `${issuer}/revoke`,
      scopes_supported: Object.keys(SCOPES),
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
  }

  /** Verifies the bearer tokens this server issued; nothing else is accepted (no token passthrough). */
  readonly verifier: OAuthTokenVerifier = {
    verifyAccessToken: async (token: string): Promise<AuthInfo> => {
      const rec = await this.o.store.lookup(token);
      if (rec?.kind !== "access")
        throw new OAuthError(OAuthErrorCode.InvalidToken, "the access token is invalid or expired");
      return {
        token,
        clientId: rec.clientId,
        scopes: rec.scopes,
        expiresAt: rec.expiresAt,
        resource: new URL(rec.resource),
      };
    },
  };

  /** Serve /authorize, /token, /register and /revoke; undefined for any other path. */
  async handle(req: Request, issuer: string, resource: string): Promise<Response | undefined> {
    const path = new URL(req.url).pathname;
    try {
      if (path === "/authorize") {
        if (req.method === "GET") return await this.authorize(req, issuer, resource);
        if (req.method === "POST") return await this.consent(req);
        return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
      }
      if (path === LOGGED_IN_PATH) {
        if (req.method === "GET") return this.afterSiteLogin(req);
        return new Response(null, { status: 405, headers: { Allow: "GET" } });
      }
      if (path === "/token" || path === "/register" || path === "/revoke") {
        if (req.method !== "POST")
          return new Response(null, { status: 405, headers: { Allow: "POST" } });
        if (path === "/token") return await this.token(req, resource);
        if (path === "/register") return await this.register(req);
        return await this.revoke(req);
      }
    } catch (e) {
      if (e instanceof OAuthError)
        return oauthJson(e.code === OAuthErrorCode.InvalidClient ? 401 : 400, e.code, e.message);
      throw e;
    }
    return undefined;
  }

  private async resolveClient(id: string): Promise<Client | undefined> {
    if (id.startsWith("https://")) return this.fetchMetadataDocument(id);
    const c = await this.o.store.client(id);
    return c
      ? {
          id,
          name: c.client_name ?? "Unnamed client",
          redirectUris: c.redirect_uris,
          metadataDocument: false,
        }
      : undefined;
  }

  /** Client ID Metadata Document: the client_id is an https URL serving the client's metadata. */
  private async fetchMetadataDocument(id: string): Promise<Client | undefined> {
    const cached = this.documents.get(id);
    if (cached && cached.expires > Date.now()) return cached.client;
    if (!URL.canParse(id)) return undefined;
    const url = new URL(id);
    if (url.protocol !== "https:" || url.pathname === "/" || url.hash || privateHost(url.hostname))
      return undefined;
    const res = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { Accept: "application/json" },
    }).catch(() => undefined);
    if (!res?.ok) return undefined;
    const text = await res.text().catch(() => "");
    if (!text || text.length > CIMD_MAX_BYTES) return undefined;
    let doc: Record<string, unknown>;
    try {
      doc = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    const uris = doc.redirect_uris;
    if (
      doc.client_id !== id ||
      typeof doc.client_name !== "string" ||
      !Array.isArray(uris) ||
      !uris.length ||
      !uris.every((u) => typeof u === "string" && validRedirectUri(u))
    )
      return undefined;
    const client: Client = {
      id,
      name: doc.client_name,
      redirectUris: uris as string[],
      metadataDocument: true,
    };
    this.documents.set(id, { client, expires: Date.now() + CIMD_TTL_MS });
    return client;
  }

  private async authorize(req: Request, issuer: string, resource: string): Promise<Response> {
    const p = new URL(req.url).searchParams;
    const clientId = p.get("client_id") ?? "";
    const redirectUri = p.get("redirect_uri") ?? "";
    const client = clientId ? await this.resolveClient(clientId) : undefined;
    // Without a known client and one of its redirect URIs there is nowhere safe to send an error.
    if (!client) return this.errorPage("Unknown client. Register it, or check its client_id.");
    const registered =
      redirectUri === "" && client.redirectUris.length === 1
        ? client.redirectUris[0]
        : client.redirectUris.find((r) => redirectMatches(r, redirectUri));
    if (!registered) return this.errorPage("This redirect_uri is not registered for the client.");
    const target = redirectUri || registered;
    const state = p.get("state") ?? undefined;
    const back = (error: string, description: string) =>
      this.redirect(target, { error, error_description: description, state, iss: issuer });
    if (p.get("response_type") !== "code")
      return back("unsupported_response_type", "only response_type=code is supported");
    const challenge = p.get("code_challenge") ?? "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || p.get("code_challenge_method") !== "S256")
      return back("invalid_request", "PKCE with code_challenge_method=S256 is required");
    const scopes = parseScopes(p.get("scope"));
    if (!scopes) return back("invalid_scope", `scopes are: ${Object.keys(SCOPES).join(", ")}`);
    const asked = p.get("resource");
    if (asked !== null && canonicalResource(asked) !== canonicalResource(resource))
      return back("invalid_target", `this server only issues tokens for ${resource}`);
    const id = random();
    this.prune();
    this.pending.set(id, {
      client,
      redirectUri: target,
      ...(state !== undefined ? { state } : {}),
      challenge,
      scopes,
      resource: canonicalResource(resource) as string,
      issuer,
      expires: Date.now() + CONSENT_TTL_MS,
    });
    return this.consentPage(id, this.pending.get(id) as Pending);
  }

  private async consent(req: Request): Promise<Response> {
    const form = await req.formData();
    const id = String(form.get("consent") ?? "");
    const p = this.pending.get(id);
    if (!p || p.expires < Date.now())
      return this.errorPage("This approval request expired. Start the connection again.");
    if (form.get("decision") !== "approve") {
      this.pending.delete(id);
      return this.redirect(p.redirectUri, {
        error: "access_denied",
        error_description: "the user denied access",
        state: p.state,
        iss: p.issuer,
      });
    }
    if (this.o.approval && !this.o.approval.check(String(form.get("code") ?? "")))
      return this.consentPage(
        id,
        p,
        "That approval code is wrong. Check the terminal running the server.",
      );
    const site = this.o.siteLogin?.(p.issuer);
    if (!site) return this.grant(id, p);
    const { run, response } = await site.start(`${LOGGED_IN_PATH}?consent=${id}`);
    p.login = run;
    p.expires = run.expiresAt + CONSENT_TTL_MS;
    return response;
  }

  /** The approved client's site login is over: hand the client its code, or let the user try again. */
  private afterSiteLogin(req: Request): Response {
    const id = new URL(req.url).searchParams.get("consent") ?? "";
    const p = this.pending.get(id);
    if (!p?.login || p.expires < Date.now())
      return this.errorPage("This approval request expired. Start the connection again.");
    if (p.login.state === "done") return this.grant(id, p);
    const site = p.login.manifest.site.name;
    p.login = undefined;
    return this.consentPage(id, p, `The login to ${site} did not finish. Allow again to retry.`);
  }

  private grant(id: string, p: Pending): Response {
    this.pending.delete(id);
    const code = random();
    this.codes.set(code, {
      clientId: p.client.id,
      redirectUri: p.redirectUri,
      challenge: p.challenge,
      scopes: p.scopes,
      resource: p.resource,
      expires: Date.now() + CODE_TTL_MS,
    });
    return this.redirect(p.redirectUri, { code, state: p.state, iss: p.issuer });
  }

  private async form(req: Request): Promise<URLSearchParams> {
    const type = req.headers.get("content-type") ?? "";
    if (!type.toLowerCase().startsWith("application/x-www-form-urlencoded"))
      throw new OAuthError(
        OAuthErrorCode.InvalidRequest,
        "the body must be application/x-www-form-urlencoded",
      );
    return new URLSearchParams(await req.text());
  }

  private async token(req: Request, resource: string): Promise<Response> {
    const f = await this.form(req);
    const clientId = f.get("client_id") ?? "";
    const asked = f.get("resource");
    if (asked !== null && canonicalResource(asked) !== canonicalResource(resource))
      throw new OAuthError(OAuthErrorCode.InvalidTarget, `tokens are only for ${resource}`);
    const grant = f.get("grant_type");
    if (grant === "authorization_code") {
      const code = this.codes.get(f.get("code") ?? "");
      if (!code || code.expires < Date.now() || code.clientId !== clientId)
        throw new OAuthError(
          OAuthErrorCode.InvalidGrant,
          "the authorization code is invalid or expired",
        );
      if (code.spentFamily) {
        // A code used twice was likely stolen: revoke what the first use produced.
        await this.o.store.revokeFamily(code.spentFamily);
        this.codes.delete(f.get("code") ?? "");
        throw new OAuthError(
          OAuthErrorCode.InvalidGrant,
          "the authorization code was already used",
        );
      }
      if (f.get("redirect_uri") !== code.redirectUri)
        throw new OAuthError(
          OAuthErrorCode.InvalidGrant,
          "redirect_uri does not match the authorization request",
        );
      const verifier = f.get("code_verifier") ?? "";
      const expected = createHash("sha256").update(verifier).digest("base64url");
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || expected !== code.challenge)
        throw new OAuthError(OAuthErrorCode.InvalidGrant, "the PKCE code_verifier does not match");
      const family = random(16);
      code.spentFamily = family;
      return this.tokens(clientId, code.scopes, code.resource, family);
    }
    if (grant === "refresh_token") {
      const presented = f.get("refresh_token") ?? "";
      const rec = await this.o.store.lookup(presented);
      if (rec?.kind !== "refresh" || rec.clientId !== clientId)
        throw new OAuthError(
          OAuthErrorCode.InvalidGrant,
          "the refresh token is invalid or expired",
        );
      if (rec.rotated) {
        // A rotated refresh token came back: someone else holds a copy. End the whole family.
        await this.o.store.revokeFamily(rec.family);
        throw new OAuthError(OAuthErrorCode.InvalidGrant, "the refresh token was already used");
      }
      const narrowed = f.get("scope") ? parseScopes(f.get("scope")) : rec.scopes;
      if (!narrowed || narrowed.some((s) => !rec.scopes.includes(s)))
        throw new OAuthError(OAuthErrorCode.InvalidScope, "a refresh cannot add scopes");
      await this.o.store.markRotated(presented);
      return this.tokens(clientId, narrowed, rec.resource, rec.family);
    }
    throw new OAuthError(
      OAuthErrorCode.UnsupportedGrantType,
      "grant_type must be authorization_code or refresh_token",
    );
  }

  private async tokens(
    clientId: string,
    scopes: Scope[],
    resource: string,
    family: string,
  ): Promise<Response> {
    const base = { clientId, scopes, resource, family };
    const access = await this.o.store.issue("access", base);
    const refresh = await this.o.store.issue("refresh", base);
    return Response.json(
      {
        access_token: access.token,
        token_type: "Bearer",
        expires_in: access.expiresIn,
        refresh_token: refresh.token,
        scope: scopes.join(" "),
      },
      { headers: jsonHeaders },
    );
  }

  private async register(req: Request): Promise<Response> {
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return oauthJson(400, "invalid_client_metadata", "the body must be a JSON object");
    }
    const uris = body.redirect_uris;
    if (
      !Array.isArray(uris) ||
      !uris.length ||
      uris.length > 10 ||
      !uris.every((u) => typeof u === "string" && validRedirectUri(u))
    )
      return oauthJson(
        400,
        "invalid_redirect_uri",
        "redirect_uris must list https URLs or http URLs on localhost, without fragments",
      );
    const grants = (body.grant_types as unknown[] | undefined) ?? ["authorization_code"];
    if (
      !Array.isArray(grants) ||
      !grants.includes("authorization_code") ||
      grants.some((g) => g !== "authorization_code" && g !== "refresh_token")
    )
      return oauthJson(
        400,
        "invalid_client_metadata",
        "grant_types: authorization_code, refresh_token",
      );
    const types = (body.response_types as unknown[] | undefined) ?? ["code"];
    if (!Array.isArray(types) || types.some((t) => t !== "code"))
      return oauthJson(400, "invalid_client_metadata", "response_types: code");
    const name = typeof body.client_name === "string" ? body.client_name.slice(0, 200) : undefined;
    const rec: ClientRecord = {
      client_id: `mcpa-client-${random(18)}`,
      ...(name ? { client_name: name } : {}),
      redirect_uris: uris as string[],
      client_id_issued_at: now(),
    };
    await this.o.store.register(rec);
    return Response.json(
      {
        ...rec,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        // Public clients only: PKCE proves the code's owner, so no secret is issued.
        token_endpoint_auth_method: "none",
      },
      { status: 201, headers: jsonHeaders },
    );
  }

  private async revoke(req: Request): Promise<Response> {
    const f = await this.form(req);
    const token = f.get("token") ?? "";
    const rec = await this.o.store.lookup(token);
    // RFC 7009: a token of another client, or an unknown one, is answered the same way.
    if (rec && rec.clientId === f.get("client_id")) await this.o.store.revoke(token);
    return new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } });
  }

  private redirect(to: string, params: Record<string, string | undefined>): Response {
    const url = new URL(to);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
    return new Response(null, {
      status: 302,
      headers: {
        Location: url.href,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  private prune(): void {
    const t = Date.now();
    for (const [k, v] of this.pending) if (v.expires < t) this.pending.delete(k);
    for (const [k, v] of this.codes) if (v.expires < t) this.codes.delete(k);
  }

  private page(title: string, body: string, status = 200): Response {
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#1a1a1a}h1{font-size:1.4rem}.box{border:1px solid #ccc;border-radius:8px;padding:1rem;margin:1rem 0}.warn{color:#a30000}code{font-size:.95em}input{font:inherit;padding:.4rem;width:12rem;letter-spacing:.1em}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem;cursor:pointer}li{margin:.3rem 0}</style></head><body>${body}</body></html>`,
      { status, headers: PAGE_HEADERS },
    );
  }

  private errorPage(message: string): Response {
    return this.page(
      "Authorization failed",
      `<h1>Authorization failed</h1><p>${escapeHtml(message)}</p>`,
      400,
    );
  }

  private consentPage(id: string, p: Pending, error?: string): Response {
    const redirectHost = new URL(p.redirectUri).host;
    const who = p.client.metadataDocument
      ? `<b>${escapeHtml(p.client.name)}</b> (identified by <code>${escapeHtml(new URL(p.client.id).host)}</code>)`
      : `<b>${escapeHtml(p.client.name)}</b> (the name is the client's own claim; it is not verified)`;
    const site = this.o.siteLogin?.(p.issuer);
    const next = !site
      ? ""
      : `<p>Next, log in to ${escapeHtml(site.siteName)} ${
          site.view === "window"
            ? "in the browser window that opens on this computer"
            : "on the page that follows"
        }. This step is skipped when you are already logged in.</p>`;
    const code = this.o.approval
      ? `<p><label>Approval code, shown in the terminal running the server:<br><input name="code" autocomplete="off" autofocus placeholder="XXXX-XXXX"></label></p>`
      : "";
    const scopes = p.scopes.map((s) => `<li><b>${s}</b>: ${escapeHtml(SCOPES[s])}</li>`).join("");
    return this.page(
      `Allow access to ${this.o.serverName}?`,
      `<h1>Allow access to ${escapeHtml(this.o.serverName)}?</h1>
<p>${who} wants to use ${escapeHtml(this.o.serverName)} through your logged-in browser sessions.</p>
<div class="box"><p>It asks to:</p><ul>${scopes}</ul><p>After you approve, you are sent to <code>${escapeHtml(redirectHost)}</code>.</p></div>
${error ? `<p class="warn">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/authorize">
<input type="hidden" name="consent" value="${escapeHtml(id)}">
${code}${next}
<p><button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></p>
</form>`,
    );
  }
}
