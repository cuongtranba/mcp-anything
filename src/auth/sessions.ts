import { chmod, rm } from "node:fs/promises";
import { join } from "node:path";
import type { AgentBrowser, LaunchOptions } from "../browser/driver.ts";
import { McpaError } from "../errors.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { Paths } from "../paths.ts";
import { runAuthCheck } from "./check.ts";
import { readBrowserCookies, setSessionCookies } from "./import.ts";

export type SiteStatus = "active" | "expired" | "challenged";

/** Non-secret facts about a site session, kept in profile/<site>.json. */
export interface SiteProfile {
  userAgent?: string;
  account?: Record<string, unknown>;
  loggedInAt?: string;
  status?: SiteStatus;
  statusReason?: string;
  statusAt?: string;
  /** When the user accepted the terms-of-service notice for this site (first CLI login). */
  termsAcceptedAt?: string;
}

export const STEALTH_ARGS = ["--disable-blink-features=AutomationControlled"];
const RESAVE_MS = 5 * 60_000;

/** Owns login, the per-site runtime browser session, and the encrypted state files. */
export class Sessions {
  private readonly started = new Set<string>();
  private readonly lastSaved = new Map<string, number>();
  private headlessUa: Promise<string | undefined> | undefined;

  constructor(
    readonly browser: AgentBrowser,
    private readonly p: Paths,
    /** Session-name prefix; the CLI uses its own so it never drives a running server's browser. */
    private readonly prefix = "mcpa",
  ) {}

  runtimeSession(siteId: string): string {
    return `${this.prefix}-${siteId}`;
  }

  loginSession(siteId: string): string {
    return `${this.prefix}-login-${siteId}`;
  }

  stateFile(siteId: string): string {
    return join(this.p.state, `${siteId}.json`);
  }

  encryptedStateFile(siteId: string): string {
    return `${this.stateFile(siteId)}.enc`;
  }

  /**
   * The user agent a headless session presents when no login gave it one: the browser's own with
   * "HeadlessChrome" written as "Chrome", because bot walls such as Cloudflare refuse the headless
   * token on sight. Read once per process from a throwaway session; a failure is retried next time.
   */
  headlessUserAgent(): Promise<string | undefined> {
    this.headlessUa ??= (async () => {
      const s = `${this.prefix}-ua`;
      try {
        await this.browser.cmd(s, ["open", "about:blank"]);
        const ua = await this.browser.evaluate<string>(s, "navigator.userAgent");
        return ua.replace("HeadlessChrome", "Chrome");
      } catch {
        this.headlessUa = undefined;
        return undefined;
      } finally {
        await this.browser.close(s);
      }
    })();
    return this.headlessUa;
  }

  async hasState(siteId: string): Promise<boolean> {
    return Bun.file(this.encryptedStateFile(siteId)).exists();
  }

  async profile(siteId: string): Promise<SiteProfile> {
    const f = Bun.file(join(this.p.profile, `${siteId}.json`));
    return (await f.exists()) ? ((await f.json()) as SiteProfile) : {};
  }

  async updateProfile(siteId: string, patch: SiteProfile): Promise<SiteProfile> {
    const next = { ...(await this.profile(siteId)), ...patch };
    await Bun.write(join(this.p.profile, `${siteId}.json`), `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }

  async setStatus(siteId: string, status: SiteStatus, reason?: string): Promise<void> {
    await this.updateProfile(siteId, {
      status,
      statusReason: reason,
      statusAt: new Date().toISOString(),
    });
  }

  /**
   * Open the login page (headed by default) and wait until the manifest's auth check passes,
   * then save the encrypted state. Existing state is loaded first so a challenge can be solved.
   */
  async login(
    m: Manifest,
    o: {
      headed?: boolean;
      timeoutMs?: number;
      pollMs?: number;
      /** Stream the (headless) login page: called with the stream's loopback port, again after a relaunch. */
      onStream?: (port: number) => void;
      signal?: AbortSignal;
    } = {},
  ): Promise<SiteProfile> {
    if (!m.auth)
      throw new McpaError("NOT_FOUND", `${m.site.id} has no auth section; it needs no login`);
    const id = m.site.id;
    const session = this.loginSession(id);
    await this.browser.close(session);
    const launch: LaunchOptions = { headed: o.headed ?? true, args: STEALTH_ARGS };
    if (await this.hasState(id)) launch.state = this.encryptedStateFile(id);
    this.browser.setLaunch(session, launch);
    await this.browser.cmd(session, ["open", m.auth.loginUrl]);
    if (o.onStream) o.onStream(await this.streamPort(session));
    const deadline = Date.now() + (o.timeoutMs ?? 10 * 60_000);
    const origins = new Set(m.site.origins.map((x) => new URL(x).origin));
    try {
      while (Date.now() < deadline && !o.signal?.aborted) {
        const url = await this.browser.url(session).catch(() => "");
        // A relaunched browser (the daemon restarted under us) comes back on a blank page.
        if (url === "about:blank") {
          await this.browser.cmd(session, ["open", m.auth.loginUrl]).catch(() => undefined);
          if (o.onStream) o.onStream(await this.streamPort(session).catch(() => 0));
          continue;
        }
        if (url && origins.has(safeOrigin(url)) && !matchesAny(url, m.auth.challenge.urlPatterns)) {
          const check = await runAuthCheck(this.browser, session, m).catch(() => ({
            ok: false,
            account: undefined,
          }));
          if (check.ok) {
            const ua = await this.browser.evaluate<string>(session, "navigator.userAgent");
            // Awaited here so the finally below cannot close the session mid-save.
            return await this.adoptLogin(id, session, ua, check.account);
          }
        }
        await Bun.sleep(o.pollMs ?? 2000);
      }
      throw new McpaError("LOGIN_TIMEOUT", `login to ${m.site.name} did not finish in time`);
    } finally {
      await this.browser.close(session);
    }
  }

  /** The loopback port of a session's page stream (agent-browser's WebSocket screencast). */
  private async streamPort(session: string): Promise<number> {
    const st = await this.browser.cmd<{ enabled?: boolean; port?: number | null }>(session, [
      "stream",
      "status",
    ]);
    if (st.enabled && st.port) return st.port;
    const on = await this.browser.cmd<{ port?: number }>(session, ["stream", "enable"]);
    if (!on.port)
      throw new McpaError("BROWSER_ERROR", "agent-browser did not start the page stream");
    return on.port;
  }

  /**
   * Log in with the cookies of a browser the user is already signed in to (Dia, Chrome, or any
   * Chromium with remote debugging on). Only the site's own cookies are read, in memory, and they
   * end up only in the encrypted state.
   */
  async importLogin(m: Manifest, from: string): Promise<SiteProfile> {
    if (!m.auth)
      throw new McpaError("NOT_FOUND", `${m.site.id} has no auth section; it needs no login`);
    const hosts = [...m.site.origins, m.auth.loginUrl].map((u) => new URL(u).hostname);
    const { cookies, userAgent } = await readBrowserCookies(from, hosts);
    const id = m.site.id;
    const session = this.loginSession(id);
    await this.browser.close(session);
    this.browser.setLaunch(session, { headed: false, args: STEALTH_ARGS, userAgent });
    try {
      await this.browser.cmd(session, ["open", "about:blank"]);
      await setSessionCookies(this.browser, session, cookies);
      await this.browser.cmd(session, ["open", m.site.startUrl]);
      const check = await runAuthCheck(this.browser, session, m).catch(() => ({
        ok: false,
        account: undefined,
      }));
      if (!check.ok)
        throw new McpaError(
          "LOGIN_REQUIRED",
          `the ${m.site.name} cookies from ${from} are not logged in; log in there and retry`,
        );
      return await this.adoptLogin(id, session, userAgent, check.account);
    } finally {
      await this.browser.close(session);
    }
  }

  /** Keep a logged-in session's cookies as the site's encrypted state and restart the runtime on them. */
  async adoptLogin(
    id: string,
    session: string,
    ua: string,
    account: Record<string, unknown> | undefined,
  ): Promise<SiteProfile> {
    await this.saveState(id, session);
    await this.browser.close(this.runtimeSession(id));
    this.started.delete(id);
    return this.updateProfile(id, {
      userAgent: ua.replace("HeadlessChrome", "Chrome"),
      account,
      loggedInAt: new Date().toISOString(),
      status: "active",
      statusReason: undefined,
      statusAt: new Date().toISOString(),
    });
  }

  /** Make sure the headless runtime session is running with saved state and on a site origin. */
  async ensure(m: Manifest): Promise<string> {
    const id = m.site.id;
    const session = this.runtimeSession(id);
    const profile = await this.profile(id);
    if (m.auth?.required && !(await this.hasState(id)))
      throw new McpaError(
        "LOGIN_REQUIRED",
        `not logged in to ${m.site.name}; call mcpa_login with site "${id}"`,
        {
          preSend: true,
        },
      );
    if (profile.status === "challenged")
      throw new McpaError(
        "CHALLENGE_REQUIRED",
        `${m.site.name} showed a security challenge; call mcpa_login with site "${id}" and solve it in the window`,
        { preSend: true },
      );
    if (profile.status === "expired")
      throw new McpaError(
        "SESSION_EXPIRED",
        `${m.site.name} session expired; call mcpa_login with site "${id}"`,
        {
          preSend: true,
        },
      );
    if (!this.started.has(id)) {
      const launch: LaunchOptions = { args: STEALTH_ARGS };
      if (await this.hasState(id)) launch.state = this.encryptedStateFile(id);
      const userAgent = profile.userAgent ?? (await this.headlessUserAgent());
      if (userAgent) launch.userAgent = userAgent;
      this.browser.setLaunch(session, launch);
      await this.browser.cmd(session, ["open", m.site.startUrl]);
      this.started.add(id);
      this.lastSaved.set(id, Date.now());
    }
    return session;
  }

  /** Navigate back to the start page when the tab has wandered off the site's origins. */
  async ensureOnOrigin(m: Manifest, session: string): Promise<void> {
    const origins = new Set(m.site.origins.map((x) => new URL(x).origin));
    const url = await this.browser.url(session).catch(() => "");
    if (!origins.has(safeOrigin(url))) await this.browser.cmd(session, ["open", m.site.startUrl]);
  }

  /** Re-save rotated cookies at most every few minutes. */
  async maybeResave(m: Manifest): Promise<void> {
    const id = m.site.id;
    if (!this.started.has(id) || !(await this.hasState(id))) return;
    if (Date.now() - (this.lastSaved.get(id) ?? 0) < RESAVE_MS) return;
    await this.saveState(id, this.runtimeSession(id));
  }

  async logout(siteId: string): Promise<void> {
    await this.browser.close(this.runtimeSession(siteId));
    this.started.delete(siteId);
    await rm(this.encryptedStateFile(siteId), { force: true });
    await rm(this.stateFile(siteId), { force: true });
    await this.updateProfile(siteId, {
      status: undefined,
      account: undefined,
      loggedInAt: undefined,
    });
  }

  /** Save state of running sessions and close them. */
  async shutdown(): Promise<void> {
    for (const id of [...this.started]) {
      if (await this.hasState(id))
        await this.saveState(id, this.runtimeSession(id)).catch(() => undefined);
      await this.browser.close(this.runtimeSession(id));
    }
    this.started.clear();
  }

  /** Save a session's cookies and storage as the site's encrypted state (plaintext is refused). */
  async saveState(siteId: string, session: string): Promise<void> {
    const plain = this.stateFile(siteId);
    await this.browser.cmd(session, ["state", "save", plain]);
    if (await Bun.file(plain).exists()) {
      await rm(plain, { force: true });
      throw new McpaError(
        "STATE_NOT_ENCRYPTED",
        "agent-browser wrote plaintext state; refusing to keep it",
      );
    }
    await chmod(this.encryptedStateFile(siteId), 0o600);
    this.lastSaved.set(siteId, Date.now());
  }
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/** Match a URL against glob patterns where ** matches anything and * matches within a segment. */
export function matchesAny(url: string, patterns: string[]): boolean {
  return patterns.some((p) => {
    const re = new RegExp(
      `^${p
        .split("**")
        .map((part) =>
          part
            .split("*")
            .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
            .join("[^/]*"),
        )
        .join(".*")}$`,
    );
    return re.test(url);
  });
}
