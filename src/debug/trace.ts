import { randomBytes } from "node:crypto";
import type { CommandEvent } from "../browser/driver.ts";
import type { McpaError } from "../errors.ts";
import type { ToolSpec } from "../manifest/schema.ts";
import {
  maskValue,
  type RedactContext,
  redactUrl,
  SECRET_FIELD,
  scrubText,
  shapeOf,
} from "../redact.ts";

export interface TraceEvent {
  /** Milliseconds since the call started. */
  t: number;
  type: string;
  [k: string]: unknown;
}

/** Words in agent-browser commands that carry no user data and stay readable in traces. */
const KEYWORDS = new Set(
  `find role label placeholder text testid click fill type select press wait get attr url scroll up down
  left right cookies open close snapshot screenshot Enter Tab Escape load networkidle domcontentloaded
  button link textbox checkbox combobox heading listitem`.split(/\s+/),
);

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
}

function enumValues(schema: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) for (const x of schema) enumValues(x, out);
  else if (schema && typeof schema === "object") {
    for (const [k, v] of Object.entries(schema)) {
      if (k === "enum" && Array.isArray(v)) for (const e of v) out.add(String(e));
      else enumValues(v, out);
    }
  }
  return out;
}

/**
 * The record of one tool call. Everything is redacted as it is added (SPEC §10.2), so a trace
 * can be written to disk or put in a report as it is.
 */
export class CallTrace {
  readonly id = `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  readonly startedAt = new Date().toISOString();
  readonly events: TraceEvent[] = [];
  /** The input with every value masked to its type and length (enum values and small numbers kept). */
  readonly input: Record<string, string>;
  /** Where to save a screenshot when a UI strategy fails (debug mode only). */
  screenshotPath?: string;
  private readonly start = Date.now();
  private readonly ctx: RedactContext;
  private lastError?: McpaError;

  constructor(
    readonly site: string,
    readonly tool: ToolSpec,
    rawInput: unknown,
    account: string[] = [],
  ) {
    const input = (rawInput && typeof rawInput === "object" ? rawInput : {}) as Record<
      string,
      unknown
    >;
    this.ctx = { account, hide: strings(input), allowValues: enumValues(tool.input) };
    this.input = Object.fromEntries(
      Object.entries(input).map(([k, v]) => [
        k,
        SECRET_FIELD.test(k) ? "<dropped>" : maskValue(v, this.ctx),
      ]),
    );
    this.add("input", { input: this.input });
  }

  /** Add an event; string fields must already be safe or go through text(). */
  add(type: string, fields: Record<string, unknown> = {}): void {
    this.events.push({ t: Date.now() - this.start, type, ...fields });
  }

  /** Scrub free text (messages, page-derived strings). */
  text(s: string): string {
    return scrubText(s, this.ctx);
  }

  /** An endpoint template or UI step reference, readable but scrubbed. */
  where(w: string | undefined): string | undefined {
    if (!w) return w;
    const m = /^([A-Z]+) (\S+)$/.exec(w);
    return m ? `${m[1]} ${redactUrl(m[2] as string, this.ctx)}` : this.text(w);
  }

  /** The JSON shape of a response: keys and types only, never values. */
  shape(body: unknown): string {
    const s = this.text(JSON.stringify(shapeOf(body)));
    return s.length > 2000 ? `${s.slice(0, 2000)}…` : s;
  }

  command(e: CommandEvent): void {
    const [verb = "", ...rest] = e.args;
    let args: string[];
    if (verb === "eval") args = ["<script>"];
    else if (verb === "open") args = rest.map((a) => redactUrl(a, this.ctx));
    else
      args = rest.map((a) =>
        a.startsWith("--") || KEYWORDS.has(a) || /^\d{1,4}$/.test(a) ? a : maskValue(a, this.ctx),
      );
    this.add("browser", {
      cmd: [verb, ...args].join(" "),
      ms: e.ms,
      ok: e.ok,
      ...(e.error ? { error: this.text(e.error) } : {}),
    });
  }

  error(err: McpaError): void {
    if (this.lastError === err) return;
    this.lastError = err;
    this.add("error", {
      errorClass: err.errorClass,
      message: this.text(err.message),
      ...(err.detail.strategy ? { strategy: err.detail.strategy } : {}),
      ...(err.detail.where ? { where: this.where(err.detail.where) } : {}),
      ...(err.detail.status !== undefined ? { status: err.detail.status } : {}),
    });
  }

  /** JSON lines, the last `max` events. */
  lines(max = 200): string[] {
    return this.events.slice(-max).map((e) => JSON.stringify(e));
  }
}
