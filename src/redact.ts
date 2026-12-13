import { entropy, looksSecret } from "./util/entropy.ts";

/** Header, query and body names whose values are always dropped. */
export const SECRET_FIELD =
  /cookie|authorization|token|csrf|xsrf|session|secret|passw|api[-_]?key|sig|dtsg|lsd|jazoest|modhash|bearer|auth/i;

export interface RedactContext {
  /** Account username / display name, replaced with <me>. */
  account?: string[];
  /** Values that are allowed through as-is (enum values from input schemas). */
  allowValues?: Set<string>;
  /** Exact values to hide wherever they appear (the call's input strings), replaced with <input>. */
  hide?: string[];
}

const PII: [RegExp, string][] = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<email>"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<ip>"],
  [/\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi, "<ip>"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<redacted>"],
  // Hex tokens (CSRF, session ids) have at most 4 bits per character, so the entropy pass misses them.
  [/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{16,}\b/gi, "<redacted>"],
  // Not inside a longer number or a timestamp, and not an ISO date (2023-12-08T00:29:12+0000).
  [/(?<![\d:.T])(?!\d{4}-\d{2}-\d{2})\+?\d[\d\s().-]{7,}\d/g, "<phone>"],
  [
    /\b\d{1,5}\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Way|Court|Ct)\b\.?/g,
    "<address>",
  ],
  [/\b\d{6,}\b/g, "<id>"],
];

const PERSONAL_PATH = /(\/(?:user|u|profile|people|maps\/place|maps\/dir)\/)([^/?#]+)/gi;

/** Scrub personal data and high-entropy strings out of free text. */
export function scrubText(text: string, ctx: RedactContext = {}): string {
  let out = text;
  for (const v of [...(ctx.hide ?? [])].sort((a, b) => b.length - a.length)) {
    if (v.length >= 3) out = out.split(v).join("<input>");
  }
  for (const name of ctx.account ?? []) {
    if (name && name.length >= 2) out = out.split(name).join("<me>");
  }
  out = out.replace(PERSONAL_PATH, "$1<redacted>");
  out = out.replace(
    /(facebook\.com\/)(?!groups\b|pages\b|watch\b|marketplace\b|events\b)([A-Za-z0-9.]{3,})/gi,
    "$1<redacted>",
  );
  for (const [re, repl] of PII) out = out.replace(re, repl);
  out = out.replace(/[A-Za-z0-9_\-+/=.%]{20,}/g, (run) =>
    looksSecret(run) || entropy(run) >= 4.2 ? "<redacted>" : run,
  );
  return out;
}

/** Replace a value with its type and length, keeping enums and small numbers. */
export function maskValue(v: unknown, ctx: RedactContext = {}): string {
  if (typeof v === "number") return Math.abs(v) < 1000 ? String(v) : "<number>";
  if (typeof v === "boolean" || v === null) return String(v);
  const s = typeof v === "string" ? v : JSON.stringify(v);
  if (ctx.allowValues?.has(s)) return s;
  return `<${typeof v === "string" ? "string" : Array.isArray(v) ? "array" : typeof v}:${s.length}>`;
}

/** Keep the URL's origin and path (scrubbed); drop query values. */
export function redactUrl(url: string, ctx: RedactContext = {}): string {
  try {
    const u = new URL(url);
    const keys = [...u.searchParams.keys()];
    const q = keys.length
      ? `?${keys.map((k) => `${k}=${SECRET_FIELD.test(k) ? "<dropped>" : maskValue(u.searchParams.get(k) ?? "", ctx)}`).join("&")}`
      : "";
    return `${u.origin}${scrubText(u.pathname, ctx)}${q}`;
  } catch {
    return scrubText(url, ctx);
  }
}

/** Header names only for secret headers; others keep a scrubbed value. */
export function redactHeaders(
  headers: Record<string, string>,
  ctx: RedactContext = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers))
    out[k] = SECRET_FIELD.test(k) ? "<dropped>" : scrubText(v, ctx);
  return out;
}

/** The JSON shape of a value: keys and types, with arrays collapsed to their first element. */
export function shapeOf(v: unknown, depth = 0): unknown {
  if (depth > 6) return "…";
  if (Array.isArray(v)) return v.length ? [shapeOf(v[0], depth + 1)] : [];
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v).slice(0, 60)) out[k] = shapeOf(x, depth + 1);
    return out;
  }
  return v === null ? "null" : typeof v;
}

/** A small scrubbed sample of a JSON value: strings truncated and scrubbed, arrays cut to 2 items
 * plus a note of how many were left out, so a reader never mistakes the sample for the whole. */
export function sampleOf(v: unknown, ctx: RedactContext = {}, depth = 0): unknown {
  if (depth > 6) return "…";
  if (Array.isArray(v)) {
    const head = v.slice(0, 2).map((x) => sampleOf(x, ctx, depth + 1));
    return v.length > 2 ? [...head, `… ${v.length - 2} more`] : head;
  }
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v).slice(0, 40))
      out[k] = SECRET_FIELD.test(k) ? "<dropped>" : sampleOf(x, ctx, depth + 1);
    return out;
  }
  if (typeof v === "string") return scrubText(v.length > 80 ? `${v.slice(0, 80)}…` : v, ctx);
  return v;
}

/** Which of the given secret values occur in text (fail-closed scan before anything leaves). */
export function findSecrets(text: string, secrets: string[]): number[] {
  const hits: number[] = [];
  secrets.forEach((s, i) => {
    if (s.length >= 8 && text.includes(s)) hits.push(i);
  });
  return hits;
}
