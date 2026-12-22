import { McpaError } from "../errors.ts";
import { findChrome } from "./chrome.ts";
import { ChromeSession, type PageFrame, type PageInput, type Viewers } from "./chrome-session.ts";
import type { BrowserDriver, CmdOptions, CommandEvent, LaunchOptions } from "./driver.ts";
import type { CdpCookie } from "./state-file.ts";

export interface ChromeOptions {
  /** State encryption key. */
  key: string;
  /** Chrome executable (default: MCPA_CHROME_BIN, else the first one found). */
  bin?: string;
  /** Close a browser nobody used for this long (default 15 minutes). */
  idleTimeoutMs?: number;
}

/** A session's page as a live picture that takes mouse and keyboard input. */
export interface PageStream {
  /** Show every frame until the returned function is called. */
  watch(show: (f: PageFrame) => void): () => void;
  input(i: PageInput): void;
}

interface Entry {
  launch?: LaunchOptions;
  /** The running browser, or the one being started. */
  running?: Promise<ChromeSession>;
  viewers: Viewers;
  idle?: ReturnType<typeof setTimeout>;
  busy: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Runs the tools' browser sessions: each is a Chrome of its own, started on first use, driven over
 * a private pipe, and closed when it has been idle. A closed session starts again with the same
 * launch options (and so the same saved login) on its next command.
 */
export class ChromeBrowser implements BrowserDriver {
  private readonly entries = new Map<string, Entry>();
  private readonly observers = new Map<string, (e: CommandEvent) => void>();
  private seenVersion?: string;

  constructor(private readonly opts: ChromeOptions) {}

  private entry(session: string): Entry {
    let e = this.entries.get(session);
    if (!e) {
      e = { viewers: { watching: new Set() }, busy: 0 };
      this.entries.set(session, e);
    }
    return e;
  }

  /** Launch options for the session's next browser; one that is still running is closed. */
  setLaunch(session: string, launch: LaunchOptions): void {
    const e = this.entry(session);
    e.launch = launch;
    void this.stop(e);
  }

  hasLaunch(session: string): boolean {
    return this.entries.get(session)?.launch !== undefined;
  }

  /** Whether the session's browser is up (or starting). */
  running(session: string): boolean {
    return this.entries.get(session)?.running !== undefined;
  }

  observe(session: string, fn: (e: CommandEvent) => void): () => void {
    this.observers.set(session, fn);
    return () => {
      if (this.observers.get(session) === fn) this.observers.delete(session);
    };
  }

  async cmd<T = Record<string, unknown>>(
    session: string,
    args: string[],
    o: CmdOptions = {},
  ): Promise<T> {
    const observer = this.observers.get(session);
    const start = Date.now();
    try {
      const data = (await this.command(session, args, o)) as T;
      observer?.({ args, ms: Date.now() - start, ok: true });
      return data;
    } catch (e) {
      const err =
        e instanceof McpaError
          ? e
          : new McpaError(
              "BROWSER_ERROR",
              `browser ${args[0] ?? ""}: ${e instanceof Error ? e.message : String(e)}`,
            );
      observer?.({ args, ms: Date.now() - start, ok: false, error: err.message });
      throw err;
    }
  }

  private async command(session: string, args: string[], o: CmdOptions): Promise<unknown> {
    if (args[0] === "close") {
      const e = this.entries.get(session);
      if (e) await this.stop(e);
      return {};
    }
    const e = this.entry(session);
    if (o.relaunch === false && !e.running)
      throw new McpaError("BROWSER_ERROR", `the browser of session ${session} had closed`);
    const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    e.busy++;
    clearTimeout(e.idle);
    try {
      return await Promise.race([
        this.start(e).then((s) => execute(s, args, timeoutMs, this.opts.key)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      e.busy--;
      this.rest(e);
    }
  }

  /** The session's browser, started if it is not running. */
  private start(e: Entry): Promise<ChromeSession> {
    if (!e.running) {
      const starting = ChromeSession.start(e.launch ?? {}, {
        ...(this.opts.bin ? { bin: this.opts.bin } : {}),
        key: this.opts.key,
        viewers: e.viewers,
      });
      e.running = starting;
      const forget = () => {
        if (e.running === starting) e.running = undefined;
      };
      starting.then((s) => {
        this.seenVersion = s.version;
        // A browser that is closing takes no more commands: the next one starts a new browser.
        s.onClose(forget);
      }, forget);
    }
    return e.running;
  }

  private async stop(e: Entry): Promise<void> {
    clearTimeout(e.idle);
    const running = e.running;
    e.running = undefined;
    e.viewers.last = undefined;
    await running?.then(
      (s) => s.close(),
      () => undefined,
    );
  }

  private rest(e: Entry): void {
    clearTimeout(e.idle);
    if (!e.running || e.busy || e.viewers.watching.size) return;
    e.idle = setTimeout(() => void this.stop(e), this.opts.idleTimeoutMs ?? 15 * 60_000);
    e.idle.unref();
  }

  async evaluate<T = unknown>(session: string, expression: string, o: CmdOptions = {}): Promise<T> {
    return (await this.cmd<{ result: T }>(session, ["eval", expression], o)).result;
  }

  async url(session: string): Promise<string> {
    return (await this.cmd<{ url: string }>(session, ["get", "url"])).url;
  }

  async setCookies(session: string, cookies: CdpCookie[]): Promise<void> {
    await (await this.start(this.entry(session))).setCookies(cookies);
  }

  /** Every cookie of a session's browser, for any URL; none when it is not running. */
  async runningCookies(session: string): Promise<CdpCookie[]> {
    return (await (await this.entries.get(session)?.running)?.allCookies()) ?? [];
  }

  /** Watch and drive a session's page (the login page shown to a user who is elsewhere). */
  stream(session: string): PageStream {
    const e = this.entry(session);
    const sync = () => e.running?.then((s) => s.stream()).catch(() => undefined);
    return {
      watch: (show) => {
        e.viewers.watching.add(show);
        clearTimeout(e.idle);
        // Chrome sends a frame only when the page changes, so start from the last one.
        if (e.viewers.last) show(e.viewers.last);
        void sync();
        return () => {
          e.viewers.watching.delete(show);
          void sync();
          this.rest(e);
        };
      },
      input: (i) => {
        void e.running?.then((s) => s.input(i)).catch(() => undefined);
      },
    };
  }

  async close(session: string): Promise<void> {
    await this.cmd(session, ["close"]).catch(() => undefined);
    this.entries.delete(session);
  }

  /** The version of the Chrome in use, e.g. "159.0.8154.113". */
  async version(): Promise<string> {
    if (this.seenVersion) return this.seenVersion;
    const bin = this.opts.bin ?? findChrome();
    if (!bin) return "not found";
    const out = await new Response(
      Bun.spawn([bin, "--version"], { stdin: "ignore", stderr: "ignore" }).stdout,
    ).text();
    return /\d+(\.\d+)+/.exec(out)?.[0] ?? "unknown";
  }
}

const FIND_KINDS = new Set(["role", "label", "placeholder", "testid", "text"]);

/** `find <kind> <value> <verb> [value] [--name <name>] [--exact]` */
function parseFind(args: string[]) {
  const [kind = "", value = "", verb = "click", ...rest] = args;
  if (!FIND_KINDS.has(kind)) throw new Error(`unknown locator "${kind}"`);
  // The action's own value comes first and may itself look like a flag.
  const arg = ["fill", "type", "select"].includes(verb) ? rest.shift() : undefined;
  const at = rest.indexOf("--name");
  const name = at >= 0 ? rest[at + 1] : undefined;
  return {
    find: { kind, value, exact: rest.includes("--exact"), ...(name !== undefined ? { name } : {}) },
    verb,
    arg,
  };
}

/** One command, in the words agent-browser uses, so steps and traces read the same for both. */
async function execute(
  s: ChromeSession,
  args: string[],
  timeoutMs: number,
  key: string,
): Promise<unknown> {
  const [verb = "", a = "", b = "", c = ""] = args;
  switch (verb) {
    case "open":
      return s.open(a);
    case "eval":
      return { result: await s.evaluate(a) };
    case "get":
      if (a === "url") return { url: await s.url() };
      if (a === "text" || a === "attr") return s.act({ kind: "css", value: b }, a, c);
      break;
    case "find": {
      const f = parseFind(args.slice(1));
      return s.act(f.find, f.verb, f.arg);
    }
    case "click":
    case "fill":
    case "type":
    case "select":
    case "scrollintoview":
      return s.act({ kind: "css", value: a }, verb, b);
    case "cookies":
      return { cookies: await s.cookies() };
    default:
      await perform(s, args, timeoutMs, key);
      return {};
  }
  throw unknownCommand(args);
}

/** The commands with nothing to report. */
async function perform(
  s: ChromeSession,
  args: string[],
  timeoutMs: number,
  key: string,
): Promise<void> {
  const [verb = "", a = "", b = ""] = args;
  if (verb === "press") return s.press(a);
  if (verb === "scroll") return s.scroll(a, Number(b) || 300);
  if (verb === "screenshot") return s.screenshot(a);
  if (verb === "keyboard" && a === "type") return s.type(b);
  if (verb === "state" && a === "save") return s.saveState(`${b}.enc`, key);
  if (verb === "wait") {
    if (a === "--text") return s.waitText(b, timeoutMs);
    if (a === "--url") return s.waitUrl(b, timeoutMs);
    if (a === "--load") return s.waitLoad(b, timeoutMs);
    return /^\d+$/.test(a) ? Bun.sleep(Number(a)) : s.waitVisible(a, timeoutMs);
  }
  throw unknownCommand(args);
}

const unknownCommand = (args: string[]) =>
  new Error(`unknown browser command "${args.slice(0, 2).join(" ")}"`);
