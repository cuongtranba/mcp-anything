import type { Readable, Writable } from "node:stream";
import { McpaError } from "../errors.ts";
import type { CdpCookie } from "./state-file.ts";

export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

interface Message {
  id?: number;
  error?: { message: string };
  result?: unknown;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
}

/** One Chrome DevTools Protocol connection, over whatever carries its JSON messages. */
export class Cdp {
  private readonly pending = new Map<
    number,
    { resolve: (v: never) => void; reject: (e: Error) => void }
  >();
  private readonly listeners = new Set<(e: CdpEvent) => void>();
  private nextId = 0;
  private gone?: string;

  constructor(
    private readonly write: (text: string) => void,
    private readonly end: () => void,
  ) {}

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    if (this.gone) return Promise.reject(new McpaError("BROWSER_ERROR", this.gone));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve: resolve as (v: never) => void, reject });
      this.write(
        JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }),
      );
    });
  }

  /** See every event until the returned function is called. */
  on(fn: (e: CdpEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  receive(text: string): void {
    const msg = JSON.parse(text) as Message;
    if (msg.id === undefined) {
      if (msg.method)
        for (const fn of this.listeners)
          fn({
            method: msg.method,
            params: msg.params ?? {},
            ...(msg.sessionId ? { sessionId: msg.sessionId } : {}),
          });
      return;
    }
    const w = this.pending.get(msg.id);
    if (!w) return;
    this.pending.delete(msg.id);
    if (msg.error) w.reject(new Error(msg.error.message));
    else w.resolve(msg.result as never);
  }

  /** The browser is gone: every command still waiting for an answer fails. */
  fail(reason: string): void {
    this.gone ??= reason;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const w of waiting) w.reject(new McpaError("BROWSER_ERROR", this.gone));
  }

  close(): void {
    this.end();
    this.fail("the browser connection closed");
  }
}

/** Make these the browser's only cookies. */
export async function replaceCookies(cdp: Cdp, cookies: CdpCookie[]): Promise<void> {
  await cdp.send("Storage.clearCookies");
  if (!cookies.length) return;
  await cdp.send("Storage.setCookies", {
    cookies: cookies.map(({ size: _s, session, expires, ...rest }) =>
      session || !expires || expires <= 0 ? rest : { ...rest, expires },
    ),
  });
}

/** Talk to a Chrome started with --remote-debugging-pipe: JSON messages separated by NUL bytes. */
export function pipeCdp(input: Writable, output: Readable): Cdp {
  const cdp = new Cdp(
    (text) => input.write(`${text}\0`),
    () => input.end(),
  );
  let parts: Buffer[] = [];
  output.on("data", (chunk: Buffer) => {
    let from = 0;
    for (;;) {
      const at = chunk.indexOf(0, from);
      if (at < 0) break;
      parts.push(chunk.subarray(from, at));
      const text = Buffer.concat(parts).toString("utf8");
      parts = [];
      from = at + 1;
      cdp.receive(text);
    }
    if (from < chunk.length) parts.push(chunk.subarray(from));
  });
  // A write to a Chrome that just exited fails with EPIPE; its exit is what gets reported.
  input.on("error", () => undefined);
  output.on("error", () => undefined);
  return cdp;
}

/** Connect to a browser that is already running, through its DevTools WebSocket URL. */
export async function connectCdp(url: string): Promise<Cdp> {
  const ws = new WebSocket(url);
  const cdp = new Cdp(
    (text) => ws.send(text),
    () => ws.close(),
  );
  ws.onmessage = (ev) => cdp.receive(String(ev.data));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new McpaError(
            "BROWSER_ERROR",
            "the browser did not accept the DevTools connection within 30 s",
          ),
        ),
      30_000,
    );
    ws.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new McpaError("BROWSER_ERROR", `cannot reach ${url.replace(/\/devtools.*/, "")}`));
    };
  });
  ws.onclose = () => cdp.fail("the browser connection closed");
  return cdp;
}
