import { randomBytes } from "node:crypto";
import {
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
} from "@modelcontextprotocol/server";
import type { LoginRun, LoginRuns } from "../auth/login-runs.ts";
import type { Manifest } from "../manifest/schema.ts";
import { type ApprovalCode, escapeHtml, PAGE_HEADERS, type SiteLogin } from "./oauth.ts";

/**
 * The page behind a login link (SPEC §8.1). In the window view, opening it starts a login window on
 * the server's machine and the page follows it. In the stream view, the user first types the
 * approval code the server printed; then the page shows the headless login browser live and sends
 * it their clicks and keys over a WebSocket, which is relayed to agent-browser's loopback stream.
 */
export interface ViewerData {
  run: LoginRun;
  upstream?: WebSocket;
  closed: boolean;
  window: number;
  sent: number;
}

const COOKIE = "mcpa_viewer";
/** Input events a viewer may send per second; mouse moves are throttled by the page well below it. */
const MAX_INPUT_PER_SECOND = 120;
const MOUSE_EVENTS = new Set(["mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"]);
const KEY_EVENTS = new Set(["keyDown", "keyUp"]);
const BUTTONS = new Set(["none", "left", "middle", "right"]);

const num = (v: unknown, max = 100_000) =>
  typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= max ? v : undefined;
const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : undefined);

/**
 * Only mouse and keyboard input reaches the login browser, rebuilt field by field: anything else a
 * viewer sends (stream control, navigation, unknown types) is dropped.
 */
export function viewerInput(raw: string): string | undefined {
  if (raw.length > 2048) return undefined;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const modifiers = num(m.modifiers, 15);
  if (m.type === "input_mouse") {
    const x = num(m.x);
    const y = num(m.y);
    if (!MOUSE_EVENTS.has(String(m.eventType)) || x === undefined || y === undefined) return;
    const button = BUTTONS.has(String(m.button)) ? String(m.button) : "none";
    return JSON.stringify({
      type: "input_mouse",
      eventType: m.eventType,
      x,
      y,
      button,
      clickCount: Math.min(3, Math.max(0, Math.trunc(num(m.clickCount, 3) ?? 0))),
      ...(m.eventType === "mouseWheel"
        ? { deltaX: num(m.deltaX, 10_000) ?? 0, deltaY: num(m.deltaY, 10_000) ?? 0 }
        : {}),
      ...(modifiers !== undefined ? { modifiers } : {}),
    });
  }
  if (m.type === "input_keyboard") {
    const key = str(m.key, 32);
    if (!KEY_EVENTS.has(String(m.eventType)) || !key) return undefined;
    const text = str(m.text, 4);
    return JSON.stringify({
      type: "input_keyboard",
      eventType: m.eventType,
      key,
      code: str(m.code, 32) ?? "",
      ...(text ? { text } : {}),
      ...(modifiers !== undefined ? { modifiers } : {}),
    });
  }
  return undefined;
}

function cookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return undefined;
}

const seeOther = (location: string, headers: Record<string, string> = {}) =>
  new Response(null, {
    status: 303,
    headers: { Location: location, "Cache-Control": "no-store", ...headers },
  });

export class LoginPages {
  private standaloneServer?: Bun.Server<ViewerData>;

  constructor(
    private readonly logins: LoginRuns,
    /** Needed for the stream view: the code the server printed, typed on the page before it shows anything. */
    private readonly approval?: ApprovalCode,
  ) {}

  /** For stdio: serve the login pages on a loopback port of their own, started on first use. */
  async standalone(): Promise<string> {
    if (!this.standaloneServer) {
      const hosts = localhostAllowedHostnames();
      this.standaloneServer = Bun.serve<ViewerData>({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (req, server) => {
          const rejected = hostHeaderValidationResponse(req, hosts);
          if (rejected) return rejected;
          return this.handle(req, server, `http://127.0.0.1:${server.port}`);
        },
        websocket: this.websocket,
      });
    }
    return `http://127.0.0.1:${this.standaloneServer.port}`;
  }

  async close(): Promise<void> {
    await this.standaloneServer?.stop(true);
    this.standaloneServer = undefined;
  }

  /** The site's login as a step of approving a client, who has typed the approval code if one is needed. */
  siteLogin(m: Manifest, origin: string): SiteLogin {
    return {
      siteName: m.site.name,
      view: this.logins.view,
      start: async (returnTo) => {
        const { run, ticket } = await this.logins.link(m, { returnTo, reuse: true });
        const response =
          run.view === "stream" ? this.unlock(run, ticket, origin) : seeOther(`/login/${ticket}`);
        return { run, response };
      },
    };
  }

  /** Start the run and let this browser watch and drive it. */
  private unlock(run: LoginRun, ticket: string, origin: string): Response {
    const key = this.logins.issueViewerKey(run);
    this.logins.begin(run);
    const secure = origin.startsWith("https:") ? "; Secure" : "";
    return seeOther(`/login/${ticket}`, {
      "Set-Cookie": `${COOKIE}=${key}; Path=/login/${ticket}; HttpOnly; SameSite=Strict; Max-Age=${Math.ceil((run.expiresAt - Date.now()) / 1000)}${secure}`,
    });
  }

  /** /login/<ticket>, /login/<ticket>/ws. `origin` is this server's own origin. */
  async handle(
    req: Request,
    server: Bun.Server<ViewerData>,
    origin: string,
  ): Promise<Response | undefined> {
    const parts = new URL(req.url).pathname.split("/");
    const [, first, ticket, sub] = parts;
    if (first !== "login" || !ticket || parts.length > 4 || (sub !== undefined && sub !== "ws"))
      return this.notFound();
    const run = this.logins.byTicket(ticket);
    if (!run) return this.notFound();
    const sameOrigin = req.headers.get("origin") === origin;

    if (sub === "ws") {
      if (run.view !== "stream" || run.state !== "running" || !sameOrigin)
        return new Response("Forbidden", { status: 403 });
      if (!this.logins.isViewer(run, cookie(req, COOKIE)))
        return new Response("Forbidden", { status: 403 });
      const data: ViewerData = { run, closed: false, window: 0, sent: 0 };
      return server.upgrade(req, { data })
        ? undefined
        : new Response("Upgrade required", { status: 426 });
    }

    const site = run.manifest.site.name;
    const returnTo = this.logins.returnTo(ticket);
    if (returnTo && (run.state === "done" || run.state === "failed")) return seeOther(returnTo);
    if (run.state === "done")
      return this.page(
        `Signed in to ${site}`,
        `<h1>Signed in to ${escapeHtml(site)}</h1><p>You can close this tab and go back to your chat.</p>`,
      );
    if (run.state === "failed")
      return this.page(
        `Login to ${site} did not finish`,
        `<h1>Login to ${escapeHtml(site)} did not finish</h1><p>${escapeHtml(run.error?.message ?? "")}</p><p>Ask your assistant for a new link.</p>`,
      );

    if (run.view === "window") {
      if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
      this.logins.begin(run);
      // The page reloads itself until the login is over: no script needed.
      return this.page(
        `Log in to ${site}`,
        `<h1>Log in to ${escapeHtml(site)}</h1><p>A browser window opens on this computer at the ${escapeHtml(site)} login page. Log in there (or solve the security check); this page updates when you are done.</p>`,
        200,
        { Refresh: "2" },
      );
    }

    if (!this.approval) return this.notFound();
    if (req.method === "POST") {
      if (!sameOrigin) return new Response("Forbidden", { status: 403 });
      const form = await req.formData().catch(() => undefined);
      if (!this.approval.check(String(form?.get("code") ?? "")))
        return this.codePage(
          site,
          "That approval code is wrong. Check where mcp-anything is running.",
        );
      return this.unlock(run, ticket, origin);
    }
    if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
    if (!this.logins.isViewer(run, cookie(req, COOKIE))) return this.codePage(site);
    return this.viewerPage(site, origin);
  }

  readonly websocket: Bun.WebSocketHandler<ViewerData> = {
    open: (ws) => {
      void this.connect(ws);
      void ws.data.run.finished.then(() => {
        if (ws.data.closed) return;
        const ok = ws.data.run.state === "done";
        ws.send(JSON.stringify({ type: "done", ok }));
        ws.close();
      });
    },
    message: (ws, msg) => {
      const now = Math.floor(Date.now() / 1000);
      if (ws.data.window !== now) {
        ws.data.window = now;
        ws.data.sent = 0;
      }
      if (++ws.data.sent > MAX_INPUT_PER_SECOND) return;
      const clean = viewerInput(typeof msg === "string" ? msg : "");
      const up = ws.data.upstream;
      if (clean && up?.readyState === WebSocket.OPEN) up.send(clean);
    },
    close: (ws) => {
      ws.data.closed = true;
      ws.data.upstream?.close();
    },
  };

  /** Relay the login browser's frames to the viewer, reconnecting while the run is still going. */
  private async connect(ws: Bun.ServerWebSocket<ViewerData>): Promise<void> {
    const d = ws.data;
    while (!d.closed && d.run.state === "running") {
      const port = d.run.streamPort;
      if (!port) {
        await Bun.sleep(200);
        continue;
      }
      const up = new WebSocket(`ws://127.0.0.1:${port}`);
      d.upstream = up;
      up.onmessage = (e) => {
        const text = String(e.data);
        // Frames and the viewport status only: tab lists and other stream messages stay here.
        if (text.includes('"type":"frame"') || text.includes('"type":"status"')) ws.send(text);
      };
      await new Promise<void>((res) => {
        up.onclose = () => res();
        up.onerror = () => res();
      });
      if (!d.closed) await Bun.sleep(500);
    }
  }

  private notFound(): Response {
    return this.page(
      "Login link not found",
      "<h1>This login link is not valid</h1><p>It may have expired or been used. Ask your assistant for a new link.</p>",
      404,
    );
  }

  private codePage(site: string, error?: string): Response {
    return this.page(
      `Log in to ${site}`,
      `<h1>Log in to ${escapeHtml(site)}</h1>
<p>This page will show the ${escapeHtml(site)} login page from the browser mcp-anything uses, so you can log in from here. Your password goes only to ${escapeHtml(site)}, through that browser.</p>
${error ? `<p class="warn">${escapeHtml(error)}</p>` : ""}
<form method="post">
<p><label>Approval code, shown where mcp-anything is running:<br><input name="code" autocomplete="off" autofocus placeholder="XXXX-XXXX"></label></p>
<p><button>Continue</button></p>
</form>`,
      error ? 403 : 200,
    );
  }

  private viewerPage(site: string, origin: string): Response {
    const nonce = randomBytes(16).toString("base64");
    const ws = origin.replace(/^http/, "ws");
    return this.page(
      `Log in to ${site}`,
      `<h1>Log in to ${escapeHtml(site)}</h1>
<p id="state">Connecting to the login browser…</p>
<input id="kb" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Keyboard input for the login page" style="position:absolute;left:-9999px;width:1px;height:1px">
<img id="screen" alt="The ${escapeHtml(site)} login page" style="width:100%;border:1px solid #ccc;border-radius:8px;touch-action:none;cursor:default">
<script nonce="${nonce}">${VIEWER_JS}</script>`,
      200,
      {
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'self' ${ws}; form-action 'self'; frame-ancestors 'none'`,
      },
      "max-width:72rem",
    );
  }

  private page(
    title: string,
    body: string,
    status = 200,
    extra: Record<string, string> = {},
    width = "max-width:34rem",
  ): Response {
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;${width};margin:2rem auto;padding:0 1rem;color:#1a1a1a}h1{font-size:1.4rem}.warn{color:#a30000}input{font:inherit;padding:.4rem;width:12rem;letter-spacing:.1em}button{font:inherit;padding:.5rem 1rem;cursor:pointer}</style></head><body>${body}</body></html>`,
      { status, headers: { ...PAGE_HEADERS, ...extra } },
    );
  }
}

/** The viewer: draws frames, and sends pointer, wheel and key input as the stream's input events. */
const VIEWER_JS = `
const img = document.getElementById("screen"), kb = document.getElementById("kb"), state = document.getElementById("state");
let meta = { deviceWidth: 1280, deviceHeight: 720 }, done = false, lastMove = 0;
const ws = new WebSocket(location.href.split(/[?#]/)[0].replace(/^http/, "ws") + "/ws");
const send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
ws.onopen = () => { state.textContent = "Log in below. Tap or click the page, then type."; };
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.type === "frame") { img.src = "data:image/jpeg;base64," + m.data; if (m.metadata) meta = m.metadata; }
  if (m.type === "done") { done = true; location.reload(); }
};
ws.onclose = () => { if (!done) state.textContent = "The connection to the login browser closed. Reload this page to reconnect."; };
const pos = (e) => { const r = img.getBoundingClientRect(); return { x: Math.round((e.clientX - r.left) * meta.deviceWidth / r.width), y: Math.round((e.clientY - r.top) * meta.deviceHeight / r.height) }; };
const button = (b) => ["left", "middle", "right"][b] || "none";
img.addEventListener("pointerdown", (e) => { e.preventDefault(); kb.focus({ preventScroll: true }); send({ type: "input_mouse", eventType: "mousePressed", ...pos(e), button: button(e.button), clickCount: 1 }); });
img.addEventListener("pointerup", (e) => send({ type: "input_mouse", eventType: "mouseReleased", ...pos(e), button: button(e.button), clickCount: 1 }));
img.addEventListener("pointermove", (e) => { const t = Date.now(); if (e.pointerType !== "mouse" || t - lastMove < 50) return; lastMove = t; send({ type: "input_mouse", eventType: "mouseMoved", ...pos(e), button: "none", clickCount: 0 }); });
img.addEventListener("wheel", (e) => { e.preventDefault(); send({ type: "input_mouse", eventType: "mouseWheel", ...pos(e), button: "none", clickCount: 0, deltaX: e.deltaX, deltaY: e.deltaY }); }, { passive: false });
img.addEventListener("contextmenu", (e) => e.preventDefault());
img.addEventListener("dragstart", (e) => e.preventDefault());
const SPECIAL = { Enter: "\\r", Tab: "", Backspace: "", Delete: "", Escape: "", ArrowLeft: "", ArrowRight: "", ArrowUp: "", ArrowDown: "", Home: "", End: "" };
const key = (k, code, text) => { send({ type: "input_keyboard", eventType: "keyDown", key: k, code, ...(text ? { text } : {}) }); send({ type: "input_keyboard", eventType: "keyUp", key: k, code }); };
const type = (s) => { for (const c of [...s].slice(0, 256)) key(c, "", c); };
kb.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  if (e.key in SPECIAL) { e.preventDefault(); key(e.key, e.code, SPECIAL[e.key]); return; }
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) { e.preventDefault(); key(e.key, e.code, e.key); }
});
kb.addEventListener("input", () => { if (kb.value) { type(kb.value); kb.value = ""; } });
kb.addEventListener("paste", (e) => { e.preventDefault(); type(e.clipboardData.getData("text")); });
`;
