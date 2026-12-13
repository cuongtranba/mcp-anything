import type { RequestSpec, TemplateValue } from "./schema.ts";

/** {{name}} or {{scope.name}}; nothing else is allowed inside braces. */
const PLACEHOLDER = /\{\{\s*([a-zA-Z_][\w]*(?:\.[\w]+)*)\s*\}\}/g;
const WHOLE = /^\{\{\s*([a-zA-Z_][\w]*(?:\.[\w]+)*)\s*\}\}$/;

export type TemplateContext = Record<string, unknown>;

export function placeholders(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((m) => m[1] as string);
}

/** Every placeholder name used anywhere in a template value. */
export function collectPlaceholders(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(...placeholders(value));
  else if (Array.isArray(value)) for (const v of value) collectPlaceholders(v, out);
  else if (value && typeof value === "object")
    for (const v of Object.values(value)) collectPlaceholders(v, out);
  return out;
}

function lookup(ctx: TemplateContext, name: string): unknown {
  let cur: unknown = ctx;
  for (const part of name.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function stringify(v: unknown): string {
  if (v === undefined || v === null) return "";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/**
 * Render a template string. A string that is exactly one placeholder keeps the value's type;
 * otherwise each value is converted to text and passed through encode before splicing.
 */
export function renderString(
  text: string,
  ctx: TemplateContext,
  encode: (s: string) => string = (s) => s,
): unknown {
  const whole = WHOLE.exec(text);
  if (whole) return lookup(ctx, whole[1] as string);
  return renderInline(text, ctx, encode);
}

/** Render a template string, always producing text. */
export function renderInline(
  text: string,
  ctx: TemplateContext,
  encode: (s: string) => string = (s) => s,
): string {
  return text.replace(PLACEHOLDER, (_m, name: string) => encode(stringify(lookup(ctx, name))));
}

/** Render every string in a JSON-like value; keys whose value renders to undefined are dropped. */
export function renderValue(value: TemplateValue, ctx: TemplateContext): unknown {
  if (typeof value === "string") return renderString(value, ctx);
  if (Array.isArray(value)) return value.map((v) => renderValue(v, ctx));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const r = renderValue(v, ctx);
      if (r !== undefined) out[k] = r;
    }
    return out;
  }
  return value;
}

/** Split a URL template into its literal origin and the rest, so placeholders never touch the origin. */
export function splitOrigin(urlTemplate: string): { origin: string; rest: string } {
  const m = /^(https?:\/\/[^/?#]+)(.*)$/i.exec(urlTemplate);
  if (!m) throw new Error(`not an absolute http(s) URL: ${urlTemplate}`);
  return { origin: m[1] as string, rest: m[2] as string };
}

/** Render a URL template; every value is URL-encoded so it stays inside its path segment or query value. */
export function renderUrl(urlTemplate: string, ctx: TemplateContext): string {
  const { origin, rest } = splitOrigin(urlTemplate);
  return origin + renderInline(rest, ctx, encodeURIComponent);
}

export interface RenderedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

/** Render a manifest request into a concrete HTTP request. Values cannot escape their slot. */
export function renderRequest(spec: RequestSpec, ctx: TemplateContext): RenderedRequest {
  const url = new URL(renderUrl(spec.url, ctx));
  for (const [k, v] of Object.entries(spec.query ?? {})) {
    const r = renderValue(v, ctx);
    if (r === undefined || r === null || r === "") continue;
    url.searchParams.set(k, typeof r === "object" ? JSON.stringify(r) : String(r));
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(spec.headers ?? {})) {
    const r = renderString(v, ctx);
    if (r !== undefined && r !== null) headers[k.toLowerCase()] = String(r).replace(/[\r\n]/g, "");
  }
  let body: string | undefined;
  const b = spec.body;
  if (b && "json" in b) {
    body = JSON.stringify(renderValue(b.json, ctx));
    headers["content-type"] ??= "application/json";
  } else if (b && "form" in b) {
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(b.form)) {
      const r =
        typeof v === "string" ? renderString(v, ctx) : JSON.stringify(renderValue(v.json, ctx));
      if (r !== undefined && r !== null)
        form.set(k, typeof r === "object" ? JSON.stringify(r) : String(r));
    }
    body = form.toString();
    headers["content-type"] ??= "application/x-www-form-urlencoded";
  } else if (b && "text" in b) {
    body = String(renderString(b.text, ctx) ?? "");
    if (b.contentType) headers["content-type"] ??= b.contentType;
  }
  return {
    method: spec.method,
    url: url.toString(),
    headers,
    ...(body !== undefined ? { body } : {}),
  };
}
