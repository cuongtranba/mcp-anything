import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { PageStream } from "../browser/chrome-driver.ts";
import { McpaError } from "../errors.ts";
import type { Manifest } from "../manifest/schema.ts";
import { sha256 } from "../util/hash.ts";
import type { Sessions, SiteProfile } from "./sessions.ts";

/**
 * Where the user logs in when a login link is opened: a window on the machine running the server,
 * or (when the user is elsewhere) the headless login browser shown live in the link's web page.
 */
export type LoginView = "window" | "stream";

export const LOGIN_LINK_TTL_MS = 10 * 60_000;
/** How long an expired run is still known, so its open page can say what happened. */
const ENDED_MS = 60_000;

export interface LoginRun {
  id: string;
  manifest: Manifest;
  view: LoginView;
  /** new: link made, nobody opened it yet; running: the login browser is up. */
  state: "new" | "running" | "done" | "failed";
  expiresAt: number;
  error?: McpaError;
  profile?: SiteProfile;
  /** The login browser's page, live (stream view, once running). */
  page?: PageStream;
  /** sha256 of the viewer key given to the browser that entered the approval code (stream view). */
  viewerKeyHash?: string;
  /** Settles when the run is done, failed or expired. */
  finished: Promise<void>;
}

export interface LinkOptions {
  /** A path on this server the login page goes to when the run is over, instead of ending there. */
  returnTo?: string;
  /** Finish at once, without a login window, when the saved login still works. */
  reuse?: boolean;
}

interface Internal extends LoginRun {
  reuse: boolean;
  settle(): void;
  abort: AbortController;
}

/** What a tool call keeps across the round in which the user opens a login link. */
export interface ResumeState {
  run: string;
  site: string;
  tool: string;
  client: string;
}

/**
 * Login links (SPEC §8.1): one-time, short-lived links to a page where the user logs in to a site,
 * and the login runs behind them. At most one run per site; tickets are kept only as hashes.
 */
export class LoginRuns {
  view: LoginView = "window";
  /** The origin login pages are served at; set by whoever serves them (serve --http, or a loopback page for stdio). */
  base?: () => Promise<string>;
  /** Called after a run saved a new login, so cached tokens are dropped. */
  onLoggedIn?: (siteId: string) => void;

  private readonly runs = new Map<string, Internal>();
  private readonly tickets = new Map<
    string,
    { run: string; expiresAt: number; returnTo?: string }
  >();
  private readonly key = randomBytes(32);

  constructor(
    private readonly sessions: Sessions,
    private readonly ttlMs = LOGIN_LINK_TTL_MS,
  ) {}

  /** A fresh link to the site's login page, joining the site's run if one is still open. */
  async link(
    m: Manifest,
    o: LinkOptions = {},
  ): Promise<{ url: string; ticket: string; run: LoginRun }> {
    if (!m.auth)
      throw new McpaError("NOT_FOUND", `${m.site.id} has no auth section; it needs no login`);
    if (!this.base) throw new McpaError("NOT_FOUND", "login links are not served here");
    this.sweep();
    let run = [...this.runs.values()].find(
      (r) => r.manifest.site.id === m.site.id && (r.state === "new" || r.state === "running"),
    );
    if (!run) run = this.create(m);
    if (o.reuse) run.reuse = true;
    const ticket = randomBytes(32).toString("base64url");
    this.tickets.set(sha256(ticket), {
      run: run.id,
      expiresAt: run.expiresAt,
      ...(o.returnTo !== undefined ? { returnTo: o.returnTo } : {}),
    });
    return { url: `${await this.base()}/login/${ticket}`, ticket, run };
  }

  /** The run a ticket opens, while it has not expired. */
  byTicket(ticket: string): LoginRun | undefined {
    this.sweep();
    const t = this.tickets.get(sha256(ticket));
    return t ? this.runs.get(t.run) : undefined;
  }

  /** Where the ticket's login page goes when its run is over. */
  returnTo(ticket: string): string | undefined {
    return this.tickets.get(sha256(ticket))?.returnTo;
  }

  get(id: string): LoginRun | undefined {
    this.sweep();
    return this.runs.get(id);
  }

  /** Start the login browser for a run that has not started yet (the user opened its link). */
  begin(run: LoginRun): void {
    const r = this.runs.get(run.id);
    if (r?.state !== "new") return;
    r.state = "running";
    const id = r.manifest.site.id;
    const login = async (): Promise<SiteProfile> => {
      if (r.reuse && (await this.sessions.isLoggedIn(r.manifest))) return this.sessions.profile(id);
      const profile = await this.sessions.login(r.manifest, {
        headed: r.view === "window",
        timeoutMs: Math.max(0, r.expiresAt - Date.now()),
        signal: r.abort.signal,
        ...(r.view === "stream"
          ? {
              onStream: (page: PageStream) => {
                r.page = page;
              },
            }
          : {}),
      });
      this.onLoggedIn?.(id);
      return profile;
    };
    login()
      .then(
        (profile) => {
          r.state = "done";
          r.profile = profile;
        },
        (e: unknown) => {
          r.state = "failed";
          r.error =
            e instanceof McpaError
              ? e
              : new McpaError("LOGIN_TIMEOUT", `login to ${r.manifest.site.name} failed`);
        },
      )
      .finally(() => r.settle());
  }

  /** Wait until a run is over (or the wait times out) and return it. */
  async wait(id: string, timeoutMs = this.ttlMs): Promise<LoginRun | undefined> {
    const r = this.runs.get(id);
    if (!r) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      r.finished,
      new Promise<void>((res) => {
        timer = setTimeout(res, Math.max(0, Math.min(timeoutMs, r.expiresAt - Date.now())));
      }),
    ]);
    clearTimeout(timer);
    this.sweep();
    return r;
  }

  /** Give the browser that proved it can see the approval code a key to watch and drive the run. */
  issueViewerKey(run: LoginRun): string {
    const key = randomBytes(32).toString("base64url");
    const r = this.runs.get(run.id);
    if (r) r.viewerKeyHash = sha256(key);
    return key;
  }

  isViewer(run: LoginRun, key: string | undefined): boolean {
    if (!key || !run.viewerKeyHash) return false;
    const a = Buffer.from(sha256(key));
    const b = Buffer.from(run.viewerKeyHash);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Integrity-protected request state: it comes back from the client and is untrusted until verified. */
  seal(s: ResumeState): string {
    const body = Buffer.from(JSON.stringify(s)).toString("base64url");
    return `${body}.${this.mac(body)}`;
  }

  open(state: string | undefined): ResumeState | undefined {
    if (!state) return undefined;
    const [body, mac] = state.split(".");
    if (!body || !mac) return undefined;
    const want = Buffer.from(this.mac(body));
    const got = Buffer.from(mac);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return undefined;
    try {
      return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as ResumeState;
    } catch {
      return undefined;
    }
  }

  /** Stop every open run (server shutdown). */
  close(): void {
    for (const r of this.runs.values()) r.abort.abort();
  }

  private mac(body: string): string {
    return createHmac("sha256", this.key).update(body).digest("base64url");
  }

  private create(m: Manifest): Internal {
    let settle = () => {};
    const finished = new Promise<void>((res) => {
      settle = res;
    });
    const run: Internal = {
      id: randomBytes(16).toString("base64url"),
      manifest: m,
      view: this.view,
      reuse: false,
      state: "new",
      expiresAt: Date.now() + this.ttlMs,
      finished,
      settle,
      abort: new AbortController(),
    };
    this.runs.set(run.id, run);
    return run;
  }

  /** Expired runs fail, and are forgotten with their tickets a little later. */
  private sweep(): void {
    const now = Date.now();
    for (const [h, t] of this.tickets) if (t.expiresAt + ENDED_MS <= now) this.tickets.delete(h);
    for (const [id, r] of this.runs) {
      if (r.expiresAt > now) continue;
      if (r.state === "new" || r.state === "running") {
        r.abort.abort();
        r.state = "failed";
        r.error = new McpaError(
          "LOGIN_TIMEOUT",
          `the login link for ${r.manifest.site.name} expired`,
        );
        r.settle();
      }
      if (r.expiresAt + ENDED_MS <= now) this.runs.delete(id);
    }
  }
}
