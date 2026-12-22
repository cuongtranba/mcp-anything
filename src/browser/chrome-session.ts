import { writeFile } from "node:fs/promises";
import { type CdpEvent, replaceCookies } from "./cdp.ts";
import { type ChromeProcess, launchChrome } from "./chrome.ts";
import type { LaunchOptions } from "./driver.ts";
import { COMMAND_MODIFIERS, type KeyInfo, keyInfo, parseChord } from "./keys.ts";
import * as page from "./page-scripts.ts";
import {
  type CdpCookie,
  type OriginStorage,
  readState,
  type StorageState,
  writeState,
} from "./state-file.ts";

const LOAD_TIMEOUT_MS = 30_000;
/** How long to follow a navigation that a click or key press started. */
const FOLLOW_MS = 5000;
/** How long to wait for an element to stop moving and for a passing overlay to go away. */
const REACHABLE_MS = 1000;
const POLL_MS = 50;
const IDLE_NETWORK_MS = 500;
const BLANK_PAGE = Buffer.from("<html></html>").toString("base64");

interface Tab {
  targetId: string;
  sessionId: string;
  /** Domains are on and the tab runs. */
  ready: Promise<void>;
  /** Pages shown so far, the load state of the current one, and whether another is on its way. */
  commits: number;
  loaded: boolean;
  navigating: boolean;
  dialogs: number;
}

/** One frame of the page, as the login viewer expects it. */
export interface PageFrame {
  type: "frame";
  data: string;
  metadata: Record<string, unknown>;
}

/** Who is watching a session, kept by the driver so it outlives a browser that restarts. */
export interface Viewers {
  watching: Set<(f: PageFrame) => void>;
  last?: PageFrame;
}

export type PageInput =
  | {
      type: "input_mouse";
      eventType: string;
      x: number;
      y: number;
      button: string;
      clickCount: number;
      deltaX?: number;
      deltaY?: number;
      modifiers?: number;
    }
  | {
      type: "input_keyboard";
      eventType: string;
      key: string;
      code: string;
      text?: string;
      modifiers?: number;
    };

interface RemoteObject {
  type?: string;
  subtype?: string;
  value?: unknown;
  objectId?: string;
  description?: string;
}

interface EvalResult {
  result: RemoteObject;
  exceptionDetails?: { text: string; exception?: { description?: string } };
}

interface AxNode {
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  backendDOMNodeId?: number;
}

const originOf = (url: string): string | undefined => {
  if (!/^https?:/.test(url) || !URL.canParse(url)) return undefined;
  return new URL(url).origin;
};
const squash = (v: unknown) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();
const axRole = (v: unknown) => {
  const r = String(v ?? "").toLowerCase();
  return r === "image" ? "img" : r === "rootwebarea" ? "document" : r;
};

/** `*` matches anything, and a pattern without one matches any URL that contains it. */
function urlMatches(pattern: string, url: string): boolean {
  if (!pattern.includes("*")) return url.includes(pattern);
  const re = pattern
    .split(/\*+/)
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${re}$`, "s").test(url);
}

/**
 * A running Chrome with one site's page: its tabs, page actions and storage. Actions go to the
 * active tab, which is the newest one: a link or script that opens a tab moves the work there, and
 * closing it moves the work back.
 */
export class ChromeSession {
  private tabs: Tab[] = [];
  private changed = new Set<() => void>();
  /** Origins whose storage belongs to this session: loaded with its state, or visited since. */
  private readonly origins = new Set<string>();
  /** Set while a tab of our own opens, so it is not taken for one the page opened. */
  private scratch?: (tab: Tab) => void;
  private userAgent?: string;
  private streaming?: Tab;
  private readonly closing = new Set<() => void>();
  private closed = false;

  private constructor(
    private readonly chrome: ChromeProcess,
    private readonly viewers: Viewers,
  ) {}

  static async start(
    launch: LaunchOptions,
    o: { bin?: string; key: string; viewers: Viewers },
  ): Promise<ChromeSession> {
    const state = launch.state ? await readState(launch.state, o.key) : undefined;
    const chrome = await launchChrome({
      ...(o.bin ? { bin: o.bin } : {}),
      ...(launch.headed ? { headed: true } : {}),
      ...(launch.args ? { args: launch.args } : {}),
    });
    const s = new ChromeSession(chrome, o.viewers);
    try {
      await s.init(launch, state);
      return s;
    } catch (e) {
      await s.close();
      throw e;
    }
  }

  get version(): string {
    return this.chrome.version;
  }

  private async init(launch: LaunchOptions, state: StorageState | undefined): Promise<void> {
    // Bot walls such as Cloudflare refuse the headless token on sight, so a headless browser that
    // was given no user agent presents its own with "HeadlessChrome" written as "Chrome".
    const own = this.chrome.userAgent;
    this.userAgent =
      launch.userAgent ??
      (own.includes("HeadlessChrome") ? own.replace("HeadlessChrome", "Chrome") : undefined);
    void this.chrome.exited.then(() => this.end());
    this.chrome.cdp.on((e) => this.onEvent(e));
    await this.chrome.cdp.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: [{ type: "page" }],
    });
    if (!(await this.until(() => this.tabs.length > 0, LOAD_TIMEOUT_MS)))
      throw new Error("Chrome opened no page");
    const tab = await this.active();
    if (state) await this.loadState(tab, state);
    if (launch.headed) await this.send(tab, "Page.bringToFront");
    if (this.viewers.watching.size) await this.stream();
  }

  async close(): Promise<void> {
    this.end();
    await this.chrome.close();
  }

  /** Called once, as soon as the browser is closing or gone. */
  onClose(fn: () => void): void {
    if (this.closed) fn();
    else this.closing.add(fn);
  }

  private end(): void {
    this.closed = true;
    for (const fn of this.closing) fn();
    this.closing.clear();
    this.notify();
  }

  // Events

  private onEvent(e: CdpEvent): void {
    const p = e.params;
    if (e.method === "Target.attachedToTarget") {
      const info = p.targetInfo as { targetId: string; type: string; openerId?: string };
      if (info.type === "page") this.attach(info, p.sessionId as string);
      return;
    }
    if (e.method === "Target.detachedFromTarget") {
      this.tabs = this.tabs.filter((t) => t.sessionId !== p.sessionId);
      this.notify();
      // The last tab closed (the user closed the login window): nothing is left to work in.
      if (!this.tabs.length) void this.close();
      else void this.stream();
      return;
    }
    const tab = this.tabs.find((t) => t.sessionId === e.sessionId);
    if (!tab) return;
    const main = p.frameId === tab.targetId;
    switch (e.method) {
      case "Page.frameNavigated": {
        const frame = p.frame as { parentId?: string; url: string };
        if (frame.parentId) return;
        tab.commits++;
        tab.loaded = false;
        tab.navigating = false;
        const origin = originOf(frame.url);
        if (origin) this.origins.add(origin);
        break;
      }
      case "Page.loadEventFired":
        tab.loaded = true;
        break;
      case "Page.frameRequestedNavigation":
        if (main && p.disposition === "currentTab") tab.navigating = true;
        break;
      case "Page.frameStartedLoading":
        if (main) tab.navigating = true;
        break;
      case "Page.frameStoppedLoading":
        if (main) tab.navigating = false;
        break;
      case "Page.javascriptDialogOpening":
        // The page stands still until a dialog is answered. Accept the ones with nothing to
        // decide; a confirm or prompt is cancelled, because nobody agreed to what it asks.
        tab.dialogs++;
        void this.send(tab, "Page.handleJavaScriptDialog", {
          accept: p.type === "alert" || p.type === "beforeunload",
        }).catch(() => undefined);
        break;
      case "Page.screencastFrame": {
        void this.send(tab, "Page.screencastFrameAck", { sessionId: p.sessionId }).catch(
          () => undefined,
        );
        const frame: PageFrame = {
          type: "frame",
          data: p.data as string,
          metadata: p.metadata as Record<string, unknown>,
        };
        this.viewers.last = frame;
        for (const show of this.viewers.watching) show(frame);
        return;
      }
      case "Inspector.targetCrashed":
        // Commands to a crashed page never answer: end the browser, and the next call starts anew.
        void this.close();
        return;
      default:
        return;
    }
    this.notify();
  }

  private attach(info: { targetId: string; openerId?: string }, sessionId: string): void {
    const tab: Tab = {
      targetId: info.targetId,
      sessionId,
      ready: Promise.resolve(),
      commits: 0,
      loaded: false,
      navigating: false,
      dialogs: 0,
    };
    tab.ready = this.prepare(tab);
    tab.ready.catch(() => undefined);
    if (this.scratch && !info.openerId) {
      this.scratch(tab);
      return;
    }
    this.tabs.push(tab);
    this.notify();
    if (this.viewers.watching.size) void tab.ready.then(() => this.stream()).catch(() => undefined);
  }

  private async prepare(tab: Tab): Promise<void> {
    await Promise.all([
      this.send(tab, "Page.enable"),
      ...(this.userAgent
        ? [this.send(tab, "Emulation.setUserAgentOverride", { userAgent: this.userAgent })]
        : []),
      // The tab is held at its start until these are in place.
      this.send(tab, "Runtime.runIfWaitingForDebugger"),
    ]);
  }

  private notify(): void {
    for (const fn of [...this.changed]) fn();
  }

  /** Wait until something the browser reports makes the condition true; false when time runs out. */
  private until(condition: () => boolean, timeoutMs: number): Promise<boolean> {
    if (condition()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        this.changed.delete(check);
        resolve(ok);
      };
      const check = () => {
        if (condition()) done(true);
        else if (this.closed) done(false);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      this.changed.add(check);
    });
  }

  // Page access

  private send<T = Record<string, unknown>>(
    tab: Tab,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    return this.chrome.cdp.send<T>(method, params, tab.sessionId);
  }

  private async active(): Promise<Tab> {
    const tab = this.tabs.at(-1);
    if (!tab) throw new Error("the browser has no open page");
    await tab.ready;
    return tab;
  }

  private value(r: EvalResult): unknown {
    if (r.exceptionDetails)
      throw new Error(
        `Evaluation error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`,
      );
    return r.result.value ?? null;
  }

  private async evalIn(tab: Tab, expression: string): Promise<unknown> {
    return this.value(
      await this.send<EvalResult>(tab, "Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      }),
    );
  }

  /** Call a page function with JSON arguments; input never becomes JavaScript source. */
  private run(tab: Tab, fn: string, ...args: unknown[]): Promise<unknown> {
    return this.evalIn(tab, `(${fn})(${args.map((a) => JSON.stringify(a)).join(", ")})`);
  }

  private async callOn(tab: Tab, objectId: string, fn: string, ...args: unknown[]) {
    return this.value(
      await this.send<EvalResult>(tab, "Runtime.callFunctionOn", {
        functionDeclaration: fn,
        objectId,
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
        awaitPromise: true,
      }),
    );
  }

  async evaluate(expression: string): Promise<unknown> {
    return this.evalIn(await this.active(), expression);
  }

  async url(): Promise<string> {
    return (await this.evaluate("location.href")) as string;
  }

  async open(url: string): Promise<{ url: string; title: string }> {
    const tab = await this.active();
    const before = tab.commits;
    const r = await this.send<{ errorText?: string; loaderId?: string }>(tab, "Page.navigate", {
      url,
    });
    if (r.errorText) throw new Error(`Navigation failed: ${r.errorText}`);
    // Without a loader it was a move within the same document, which loads nothing.
    if (
      r.loaderId &&
      !(await this.until(() => tab.commits > before && tab.loaded, LOAD_TIMEOUT_MS))
    )
      throw new Error(`the page did not finish loading within ${LOAD_TIMEOUT_MS} ms`);
    const [href, title] = (await this.evalIn(tab, "[location.href, document.title]")) as string[];
    return { url: href ?? url, title: title ?? "" };
  }

  // Finding elements

  private async locate(tab: Tab, kind: string, value: string, exact: boolean): Promise<string> {
    const fn = page.LOCATE[kind];
    if (!fn) throw new Error(`unknown locator "${kind}"`);
    const objectId = await this.object(tab, `(${fn})(${JSON.stringify(value)}, ${exact})`);
    if (!objectId)
      throw new Error(
        kind === "css" ? `Element not found: ${value}` : `No element found by ${kind} '${value}'`,
      );
    return objectId;
  }

  private async object(tab: Tab, expression: string): Promise<string | undefined> {
    const r = await this.send<EvalResult>(tab, "Runtime.evaluate", { expression });
    this.value(r);
    return r.result.objectId;
  }

  /**
   * Find by role and accessible name, as computed by Chrome. A name matches without case and as a
   * part of the element's name, or as the whole name when exact.
   */
  private async locateRole(
    tab: Tab,
    role: string,
    name: string | undefined,
    exact: boolean,
  ): Promise<string> {
    const none = () =>
      new Error(
        `No element found by role '${role}'${name === undefined ? "" : ` named '${name}'`}`,
      );
    if (/^(none|presentation|directory)$/i.test(role)) {
      const args = [role, exact, name ?? null].map((a) => JSON.stringify(a)).join(", ");
      const found = await this.object(tab, `(${page.LOCATE.roleAttribute})(${args})`);
      if (!found) throw none();
      return found;
    }
    const { nodes } = await this.send<{ nodes: AxNode[] }>(tab, "Accessibility.getFullAXTree");
    const want = squash(name);
    const seen = new Set<string>();
    for (const n of nodes) {
      if (n.ignored || axRole(n.role?.value) !== axRole(role)) continue;
      const own = squash(n.name?.value);
      const hit =
        name === undefined ||
        (exact ? own === want : own.toLowerCase().includes(want.toLowerCase()));
      if (!hit) seen.add(own);
      else if (n.backendDOMNodeId !== undefined) {
        const { object } = await this.send<{ object: RemoteObject }>(tab, "DOM.resolveNode", {
          backendNodeId: n.backendDOMNodeId,
        });
        if (object.objectId) return object.objectId;
      }
    }
    if (!seen.size) throw none();
    const names = [...seen].slice(0, 5).map((s) => JSON.stringify(s));
    throw new Error(
      `${none().message}. Names seen: ${names.join(", ")}${seen.size > 5 ? ", …" : ""}`,
    );
  }

  /** Run an action on the element a locator finds. */
  async act(
    find: { kind: string; value: string; name?: string; exact?: boolean },
    verb: string,
    value: string | undefined,
  ): Promise<Record<string, unknown>> {
    const tab = await this.active();
    const el =
      find.kind === "role"
        ? await this.locateRole(tab, find.value, find.name, find.exact === true)
        : await this.locate(tab, find.kind, find.value, find.exact === true);
    const what = find.kind === "css" ? find.value : `${find.kind} ${find.name ?? find.value}`;
    try {
      switch (verb) {
        case "click":
          return await this.click(tab, el, what);
        case "text":
          return {
            text: await this.callOn(
              tab,
              el,
              "function () { return this.innerText || this.textContent || ''; }",
            ),
          };
        case "attr":
          return {
            value: await this.callOn(
              tab,
              el,
              "function (name) { return this.getAttribute(name); }",
              value ?? "",
            ),
          };
        case "scrollintoview":
          await this.callOn(
            tab,
            el,
            "function () { this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); }",
          );
          return {};
        case "fill":
          await this.callOn(tab, el, page.CLEAR);
          await this.send(tab, "Input.insertText", { text: value ?? "" });
          return {};
        case "type":
          await this.callOn(tab, el, "function () { this.focus(); }");
          await this.typeIn(tab, value ?? "");
          return {};
        case "select": {
          const problem = await this.callOn(tab, el, page.SELECT_OPTION, value ?? "");
          if (problem) throw new Error(String(problem));
          return {};
        }
        default:
          throw new Error(`unknown action "${verb}"`);
      }
    } finally {
      void this.send(tab, "Runtime.releaseObject", { objectId: el }).catch(() => undefined);
    }
  }

  // Input

  /**
   * Click with real mouse events at the element's centre. Waits for the element to hold still and
   * refuses when something else covers it, so the click never lands on another element.
   */
  private async click(tab: Tab, el: string, what: string): Promise<Record<string, unknown>> {
    const deadline = Date.now() + REACHABLE_MS;
    let last: { x: number; y: number } | undefined;
    for (;;) {
      const p = (await this.callOn(tab, el, page.CLICK_POINT)) as {
        x: number;
        y: number;
        blocker?: string;
        gone?: boolean;
      };
      if (p.gone) throw new Error(`Element '${what}' left the page before it was clicked`);
      if (!p.blocker && last && last.x === p.x && last.y === p.y) break;
      if (Date.now() > deadline) {
        if (!p.blocker) {
          last = p;
          break;
        }
        throw new Error(
          `Element '${what}' is covered by <${p.blocker}> at its click point; nothing was clicked. Close what covers it first (often a dialog, a banner or a sticky header).`,
        );
      }
      const wait = p.blocker ? POLL_MS : 16;
      last = p.blocker ? undefined : p;
      await Bun.sleep(wait);
    }
    const { x, y } = last;
    const dialogs = tab.dialogs;
    await this.follow(tab, async () => {
      const at = { x, y, button: "left", clickCount: 1 };
      await this.send(tab, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await this.send(tab, "Input.dispatchMouseEvent", {
        ...at,
        type: "mousePressed",
        buttons: 1,
      });
      await this.send(tab, "Input.dispatchMouseEvent", {
        ...at,
        type: "mouseReleased",
        buttons: 0,
      });
    });
    return { clicked: what, ...(tab.dialogs > dialogs ? { dialogOpened: true } : {}) };
  }

  /**
   * Send input, then stay with it while it makes the page navigate or open a tab, so the next
   * command sees the new page and not the one being left. A page that does not get there within a
   * few seconds is left to the next step, which waits for what it needs.
   */
  private async follow(tab: Tab, input: () => Promise<void>): Promise<void> {
    const before = tab.commits;
    const left = () => tab.commits > before || !this.tabs.includes(tab);
    // Input that takes the page away may never be answered by the page it went to.
    await Promise.race([input(), this.until(left, 60_000)]);
    if (this.closed) return;
    if (this.tabs.includes(tab)) {
      // A navigation starts in a task after the event handlers: let the page get to it.
      await Promise.race([
        this.evalIn(tab, "new Promise((r) => setTimeout(r, 0))").catch(() => undefined),
        this.until(left, FOLLOW_MS),
      ]);
      if (tab.navigating) await this.until(() => left() || !tab.navigating, FOLLOW_MS);
    }
    const now = this.tabs.at(-1);
    if (now && now !== tab) {
      await now.ready.catch(() => undefined);
      await this.until(() => now.commits > 0 || !this.tabs.includes(now), FOLLOW_MS);
    }
  }

  private async key(tab: Tab, k: KeyInfo, modifiers = 0): Promise<void> {
    const { text, ...key } = k;
    const common = { ...key, nativeVirtualKeyCode: k.windowsVirtualKeyCode, modifiers };
    await this.send(tab, "Input.dispatchKeyEvent", {
      ...common,
      type: "keyDown",
      ...(text && !(modifiers & COMMAND_MODIFIERS) ? { text, unmodifiedText: text } : {}),
    });
    await this.send(tab, "Input.dispatchKeyEvent", { ...common, type: "keyUp" });
  }

  async press(chord: string): Promise<void> {
    const tab = await this.active();
    const { modifiers, key } = parseChord(chord);
    await this.follow(tab, () => this.key(tab, keyInfo(key), modifiers));
  }

  /** Type into whatever has the focus. */
  async type(text: string): Promise<void> {
    await this.typeIn(await this.active(), text);
  }

  private async typeIn(tab: Tab, text: string): Promise<void> {
    for (const c of text) {
      if (c === "\n" || c === "\r") await this.key(tab, keyInfo("Enter"));
      else if (c === "\t") await this.key(tab, keyInfo("Tab"));
      else await this.send(tab, "Input.insertText", { text: c });
    }
  }

  async scroll(direction: string, px: number): Promise<void> {
    const by: Record<string, [number, number]> = {
      up: [0, -px],
      down: [0, px],
      left: [-px, 0],
      right: [px, 0],
    };
    const d = by[direction];
    if (!d) throw new Error(`cannot scroll "${direction}"`);
    await this.run(await this.active(), "(x, y) => window.scrollBy(x, y)", ...d);
  }

  // Waiting

  /** Ask the page again and again; a page that is just changing counts as "not yet". */
  private async poll(ask: () => Promise<unknown>, timeoutMs: number, what: string): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await ask().catch(() => false)) return;
      if (this.closed) throw new Error("the browser closed");
      if (Date.now() >= deadline) throw new Error(`Wait timed out after ${timeoutMs}ms: ${what}`);
      await Bun.sleep(POLL_MS);
    }
  }

  async waitVisible(css: string, timeoutMs: number): Promise<void> {
    // Reported at once: waiting cannot make a selector valid.
    await this.run(await this.active(), "(v) => void document.querySelector(v)", css);
    await this.poll(
      async () => this.run(await this.active(), page.VISIBLE, css),
      timeoutMs,
      `${css} is not visible`,
    );
  }

  waitText(text: string, timeoutMs: number): Promise<void> {
    return this.poll(
      async () =>
        this.run(await this.active(), "(v) => (document.body.innerText || '').includes(v)", text),
      timeoutMs,
      `the page does not show "${text}"`,
    );
  }

  waitUrl(pattern: string, timeoutMs: number): Promise<void> {
    return this.poll(
      async () => urlMatches(pattern, await this.url()),
      timeoutMs,
      `the page url does not match ${pattern}`,
    );
  }

  async waitLoad(state: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const ready = state === "domcontentloaded" ? "!== 'loading'" : "=== 'complete'";
    await this.poll(
      () => this.evaluate(`document.readyState ${ready}`),
      timeoutMs,
      `the page did not reach ${state}`,
    );
    if (state === "networkidle") await this.waitNetworkIdle(await this.active(), deadline);
  }

  /** No request finished or still open for half a second. */
  private async waitNetworkIdle(tab: Tab, deadline: number): Promise<void> {
    const open = new Set<unknown>();
    let quietSince = Date.now();
    const stop = this.chrome.cdp.on((e) => {
      if (e.sessionId !== tab.sessionId || !e.method.startsWith("Network.")) return;
      if (e.method === "Network.requestWillBeSent") open.add(e.params.requestId);
      else if (e.method === "Network.loadingFinished" || e.method === "Network.loadingFailed")
        open.delete(e.params.requestId);
      else return;
      quietSince = Date.now();
    });
    try {
      await this.send(tab, "Network.enable");
      while (open.size || Date.now() - quietSince < IDLE_NETWORK_MS) {
        if (this.closed) throw new Error("the browser closed");
        if (Date.now() >= deadline) throw new Error("Timeout waiting for networkidle");
        await Bun.sleep(POLL_MS);
      }
    } finally {
      stop();
      await this.send(tab, "Network.disable").catch(() => undefined);
    }
  }

  // Cookies and storage

  /** The cookies the current page can use. */
  async cookies(): Promise<CdpCookie[]> {
    const tab = await this.active();
    return (await this.send<{ cookies: CdpCookie[] }>(tab, "Network.getCookies")).cookies;
  }

  async allCookies(): Promise<CdpCookie[]> {
    return (await this.chrome.cdp.send<{ cookies: CdpCookie[] }>("Storage.getCookies")).cookies;
  }

  /** Replace every cookie with these. */
  setCookies(cookies: CdpCookie[]): Promise<void> {
    return replaceCookies(this.chrome.cdp, cookies);
  }

  /** Write cookies and storage to an encrypted state file. */
  async saveState(path: string, key: string): Promise<void> {
    const cookies = (await this.allCookies()).map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      expires: c.expires ?? -1,
      size: c.size ?? 0,
      httpOnly: c.httpOnly === true,
      secure: c.secure === true,
      session: c.session === true,
      ...(c.sameSite ? { sameSite: c.sameSite } : {}),
    }));
    const tab = await this.active();
    const here = originOf(await this.url());
    const origins: OriginStorage[] = [];
    if (here) origins.push((await this.evalIn(tab, page.READ_STORAGE)) as OriginStorage);
    const others = [...this.origins].filter((o) => o !== here);
    if (others.length) {
      const own = await this.openScratch();
      try {
        await this.visitBlank(own, others, async () => {
          origins.push((await this.evalIn(own, page.READ_STORAGE)) as OriginStorage);
        });
      } finally {
        await this.chrome.cdp
          .send("Target.closeTarget", { targetId: own.targetId })
          .catch(() => undefined);
      }
    }
    const kept = origins.filter((o) => o.localStorage.length || o.sessionStorage?.length);
    await writeState(path, { cookies, origins: kept }, key);
  }

  private async loadState(tab: Tab, state: StorageState): Promise<void> {
    await this.setCookies(state.cookies);
    const stored = state.origins.filter((o) => o.localStorage.length || o.sessionStorage?.length);
    if (!stored.length) return;
    // In the session's own tab, because sessionStorage belongs to a tab.
    await this.visitBlank(
      tab,
      stored.map((o) => o.origin),
      async (origin) => {
        const s = stored.find((o) => o.origin === origin);
        this.origins.add(origin);
        await this.run(tab, page.WRITE_STORAGE, s?.localStorage ?? [], s?.sessionStorage ?? []);
      },
    );
    await this.send(tab, "Page.navigate", { url: "about:blank" });
    await this.until(() => !tab.navigating, LOAD_TIMEOUT_MS);
  }

  /** A tab of our own beside the page's, for reading storage without leaving the page. */
  private async openScratch(): Promise<Tab> {
    const opened = new Promise<Tab>((resolve) => {
      this.scratch = resolve;
    });
    try {
      await this.chrome.cdp.send("Target.createTarget", { url: "about:blank", background: true });
      const tab = await opened;
      await tab.ready;
      return tab;
    } finally {
      this.scratch = undefined;
    }
  }

  /** Stand on each origin in turn, on an empty page that we serve: nothing is sent to the site. */
  private async visitBlank(
    tab: Tab,
    origins: string[],
    fn: (origin: string) => Promise<void>,
  ): Promise<void> {
    const stop = this.chrome.cdp.on((e) => {
      if (e.method !== "Fetch.requestPaused" || e.sessionId !== tab.sessionId) return;
      void this.send(tab, "Fetch.fulfillRequest", {
        requestId: e.params.requestId,
        responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: "text/html" }],
        body: BLANK_PAGE,
      }).catch(() => undefined);
    });
    try {
      await this.send(tab, "Fetch.enable", { patterns: [{ urlPattern: "*" }] });
      for (const origin of origins) {
        const r = await this.send<{ errorText?: string }>(tab, "Page.navigate", {
          url: `${origin}/`,
        });
        if (r.errorText) throw new Error(`cannot open storage of ${origin}: ${r.errorText}`);
        await this.poll(
          async () => (await this.evalIn(tab, "location.origin")) === origin,
          FOLLOW_MS,
          `the storage of ${origin} did not open`,
        );
        await fn(origin);
      }
    } finally {
      stop();
      await this.send(tab, "Fetch.disable").catch(() => undefined);
    }
  }

  // Picture and live view

  async screenshot(path: string): Promise<void> {
    const tab = await this.active();
    const { data } = await this.send<{ data: string }>(tab, "Page.captureScreenshot", {
      format: "png",
    });
    await writeFile(path, Buffer.from(data, "base64"), { mode: 0o600 });
  }

  /** Stream the active tab while anyone watches, and follow it when the active tab changes. */
  async stream(): Promise<void> {
    const tab = this.viewers.watching.size ? this.tabs.at(-1) : undefined;
    if (tab === this.streaming) return;
    const old = this.streaming;
    this.streaming = tab;
    if (old && this.tabs.includes(old))
      await this.send(old, "Page.stopScreencast").catch(() => undefined);
    if (!tab) return;
    await tab.ready;
    await this.send(tab, "Page.startScreencast", {
      format: "jpeg",
      quality: 80,
      maxWidth: 1280,
      maxHeight: 720,
      everyNthFrame: 1,
    }).catch(() => undefined);
  }

  /** Pass a viewer's mouse or key event on. Not awaited: a slow page must not hold up the next one. */
  input(i: PageInput): void {
    const tab = this.tabs.at(-1);
    if (!tab) return;
    const { type, eventType, ...rest } = i;
    const params =
      type === "input_mouse"
        ? { deltaX: 0, deltaY: 0, ...rest }
        : {
            ...rest,
            windowsVirtualKeyCode: keyInfo(i.type === "input_keyboard" ? i.key : "")
              .windowsVirtualKeyCode,
          };
    void this.send(
      tab,
      type === "input_mouse" ? "Input.dispatchMouseEvent" : "Input.dispatchKeyEvent",
      { type: eventType, ...params },
    ).catch(() => undefined);
  }
}
