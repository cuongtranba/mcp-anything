import { NOT_SECRET_KEY } from "../manifest/validate.ts";
import {
  maskValue,
  type RedactContext,
  redactUrl,
  SECRET_FIELD,
  sampleOf,
  scrubText,
  shapeOf,
} from "../redact.ts";
import { looksSecret, SECRETISH_RUN } from "../util/entropy.ts";

export interface HarEntry {
  startedDateTime: string;
  _resourceType?: string;
  request: {
    method: string;
    url: string;
    headers: { name: string; value: string }[];
    postData?: { mimeType?: string; text?: string };
  };
  response: { status: number; content: { mimeType?: string; text?: string } };
}

export interface ProbeAction {
  at: number;
  label: string;
  /** Text the agent typed; request values equal to it are tagged as input. */
  typed?: string;
}

export interface ParamInfo {
  name: string;
  location: "path" | "query" | "body" | "header";
  varies: boolean;
  input: boolean;
  volatile: boolean;
  /** Masked or scrubbed sample values. */
  samples: string[];
  /** Where the value comes from in the live session, e.g. "cookie:csrf" or "regex:…". */
  tokenSource?: string;
  /** The manifest token that reads it (cookie, meta tag, or a regex over the page's HTML). */
  suggestedToken?: SuggestedToken;
  /** An earlier response that carried the value: the id a list returned, a page's cursor. */
  from?: { endpoint: string; path: string };
}

export type SuggestedToken =
  | { from: "cookie"; name: string }
  | { from: "meta"; name: string }
  | { from: "regex"; pattern: string; group: 1 };

/**
 * A request strategy assembled from what the probe saw, to start builder_try_request from.
 * Inputs and tokens become placeholders; safe constants stay literal; volatile, secret or
 * personal values are left out, each with a note.
 */
export interface DraftRequest {
  strategy: {
    kind: "request";
    request: {
      method: string;
      url: string;
      query?: Record<string, unknown>;
      headers?: Record<string, string>;
      body?: { json: unknown } | { form: Record<string, unknown> };
    };
    response: { format: "json" | "json-xssi" | "text" | "html" };
  };
  tokens: Record<string, SuggestedToken>;
  /** Placeholders the tool's input schema must declare. */
  inputs: string[];
  notes: string[];
}

export interface CatalogEndpoint {
  id: string;
  method: string;
  urlTemplate: string;
  kind: "json" | "graphql" | "html" | "other";
  operationName?: string;
  count: number;
  statuses: number[];
  params: ParamInfo[];
  bodyFormat?: "json" | "form" | "text";
  responseFormat: "json" | "json-xssi" | "html" | "text";
  responseShape?: unknown;
  sample?: unknown;
  triggeredBy: string[];
  examples: string[];
  draft: DraftRequest;
}

export interface Catalog {
  captureId: string;
  site: string;
  createdAt: string;
  endpoints: CatalogEndpoint[];
  webmcpTools: { name: string; description: string; inputSchema: unknown; readOnly: boolean }[];
  /** Number of entries dropped as telemetry, static assets or third-party. */
  ignored: number;
  /** Data requests to origins outside the probe's, which the catalogue leaves out: pass them as origins to include them. */
  otherOrigins: { origin: string; count: number }[];
}

export interface CatalogInput {
  captureId: string;
  site: string;
  origins: string[];
  entries: HarEntry[];
  actions: ProbeAction[];
  /** Live values used only for matching token sources; never written out. */
  cookies: { name: string; value: string }[];
  metas: { name: string; content: string }[];
  /** HTML of the pages open when the probe stopped, for finding tokens; never written out. */
  pages?: string[];
  webmcpTools: Catalog["webmcpTools"];
  redact: RedactContext;
}

const TELEMETRY =
  /\/(?:collect|track|tracking|beacon|log|logs|ping|analytics|metrics|telemetry|sentry|rum)(?:\/|$|\?)/i;
const STATIC = /^(?:image|font|audio|video)\/|css|javascript|wasm/i;
const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f-]{27,}|(?=[a-z0-9_-]*\d)[a-z0-9_-]{6,})$/i;
const NOISY_HEADERS =
  /^(?:accept|accept-language|accept-encoding|referer|user-agent|sec-|origin|content-length|connection|host|pragma|cache-control|priority|upgrade-insecure-requests|dnt)/i;

interface Parsed {
  e: HarEntry;
  url: URL;
  segments: string[];
  query: [string, string][];
  body: [string, string][];
  bodyFormat?: "json" | "form" | "text";
  headers: [string, string][];
  operationName?: string;
  graphql: boolean;
  json?: unknown;
  responseFormat: CatalogEndpoint["responseFormat"];
  at: number;
  /** The parsed JSON of a successful response. */
  data?: unknown;
}

function flatten(v: unknown, prefix = "", out: [string, string][] = []): [string, string][] {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v)) flatten(x, prefix ? `${prefix}.${k}` : k, out);
  } else out.push([prefix, typeof v === "string" ? v : JSON.stringify(v)]);
  return out;
}

function parseEntry(e: HarEntry): Parsed | undefined {
  let url: URL;
  try {
    url = new URL(e.request.url);
  } catch {
    return undefined;
  }
  const text = e.request.postData?.text ?? "";
  const mime = e.request.postData?.mimeType ?? "";
  let body: [string, string][] = [];
  let bodyFormat: Parsed["bodyFormat"];
  let json: unknown;
  if (text) {
    if (mime.includes("json") || /^[[{]/.test(text.trim())) {
      try {
        json = JSON.parse(text);
        body = flatten(json);
        bodyFormat = "json";
      } catch {
        bodyFormat = "text";
      }
    } else if (mime.includes("form") || /^[\w%.-]+=/.test(text)) {
      body = [...new URLSearchParams(text).entries()];
      bodyFormat = "form";
    } else bodyFormat = "text";
  }
  const bodyMap = Object.fromEntries(body);
  const operationName =
    (json as { operationName?: string } | undefined)?.operationName ??
    // Reddit's shreddit GraphQL names the operation "operation".
    (json as { operation?: string } | undefined)?.operation ??
    bodyMap.fb_api_req_friendly_name ??
    bodyMap.operationName ??
    (bodyMap.doc_id ? `doc_id:${bodyMap.doc_id}` : undefined) ??
    url.searchParams.get("operationName") ??
    undefined;
  const graphql = /graphql/i.test(url.pathname) || Boolean(operationName) || "query" in bodyMap;
  const rmime = e.response.content.mimeType ?? "";
  const rtext = e.response.content.text ?? "";
  const responseFormat: Parsed["responseFormat"] = rtext.startsWith(")]}'")
    ? "json-xssi"
    : rmime.includes("json")
      ? "json"
      : rmime.includes("html")
        ? "html"
        : isJson(rtext)
          ? "json"
          : "text";
  let data: unknown;
  if (e.response.status < 400 && responseFormat.startsWith("json")) {
    try {
      data = JSON.parse(rtext.replace(/^\)\]\}'[^\n]*\n?/, ""));
    } catch {
      // not JSON after all
    }
  }
  return {
    e,
    url,
    at: Date.parse(e.startedDateTime),
    data,
    segments: url.pathname.split("/").filter(Boolean),
    query: [...url.searchParams.entries()],
    body,
    bodyFormat,
    headers: e.request.headers
      .filter((h) => !NOISY_HEADERS.test(h.name))
      .map((h) => [h.name.toLowerCase(), h.value]),
    operationName,
    graphql,
    json,
    responseFormat,
  };
}

/** Some sites serve their JSON APIs as application/javascript or text/plain (VnExpress). */
function isJson(text: string): boolean {
  if (!/^\s*[[{]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function keep(p: Parsed, origins: Set<string>): boolean {
  if (!origins.has(p.url.origin)) return false;
  if (TELEMETRY.test(p.url.pathname)) return false;
  const rmime = p.e.response.content.mimeType ?? "";
  const data = p.responseFormat.startsWith("json");
  if (
    !data &&
    (STATIC.test(rmime) ||
      /\.(?:png|jpe?g|gif|svg|webp|ico|css|js|woff2?|ttf|map)$/i.test(p.url.pathname))
  )
    return false;
  const rt = (p.e._resourceType ?? "").toLowerCase();
  return rt === "xhr" || rt === "fetch" || rt === "document" || data || p.bodyFormat !== undefined;
}

/** Group captured requests into endpoints, find parameters, inputs, volatile fields and token sources. */
export function buildCatalog(c: CatalogInput): Catalog {
  const origins = new Set(c.origins.map((o) => new URL(o).origin));
  const parsed = c.entries.map(parseEntry).filter((p): p is Parsed => Boolean(p));
  const kept = parsed.filter((p) => keep(p, origins));
  const typed = c.actions.map((a) => a.typed).filter((t): t is string => Boolean(t));
  const groups = new Map<string, Parsed[]>();
  for (const p of kept) {
    const tpl = p.segments.map((s) =>
      ID_SEGMENT.test(s) || typed.includes(decodeURIComponent(s)) ? "{id}" : s,
    );
    const key = `${p.e.request.method} ${p.url.origin}/${tpl.join("/")}${p.operationName ? ` #${p.operationName}` : ""}`;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }
  const lists = [...groups.values()];
  const idOf = new Map<Parsed, string>();
  lists.forEach((list, i) => {
    for (const p of list) idOf.set(p, `e${i + 1}`);
  });
  const pages = [
    ...parsed
      .filter((p) => p.responseFormat === "html" && origins.has(p.url.origin))
      .map((p) => p.e.response.content.text ?? ""),
    ...(c.pages ?? []),
  ].filter(Boolean);
  const isSafe = (s: string) => safeText(s, c);
  const isSafeId = (s: string) => safeId(s, c);
  const tokenFor = (
    name: string,
    value: string,
  ): { label: string; token: SuggestedToken } | undefined => {
    if (value.length < 8) return undefined;
    const cookie = c.cookies.find((k) => k.value === value);
    if (cookie)
      return { label: `cookie:${cookie.name}`, token: { from: "cookie", name: cookie.name } };
    const meta = c.metas.find((m) => m.content === value);
    if (meta) return { label: `meta:${meta.name}`, token: { from: "meta", name: meta.name } };
    if (!looksSecret(value, 16) && !SECRET_FIELD.test(name)) return undefined;
    const pattern = regexFor(value, pages, isSafe);
    return pattern
      ? { label: `regex:${pattern}`, token: { from: "regex", pattern, group: 1 } }
      : undefined;
  };
  /** The latest earlier response that carried this value, as a select path. */
  const linkFor = (p: Parsed, value: string): ParamInfo["from"] => {
    if (!linkable(value) || typed.includes(value)) return undefined;
    for (let i = kept.length - 1; i >= 0; i--) {
      const q = kept[i] as Parsed;
      if (q === p || q.at > p.at || q.data === undefined) continue;
      const path = findLeaf(q.data, value);
      if (path && isSafe(path)) return { endpoint: idOf.get(q) as string, path };
    }
    return undefined;
  };
  const endpoints: CatalogEndpoint[] = [];
  lists.forEach((list, li) => {
    const first = list[0] as Parsed;
    const params: ParamInfo[] = [];
    const addParams = (
      location: ParamInfo["location"],
      pick: (p: Parsed) => [string, string][],
    ) => {
      const names = new Set(list.flatMap((p) => pick(p).map(([k]) => k)));
      for (const name of names) {
        const pairs = list
          .map((p) => [p, pick(p).find(([k]) => k === name)?.[1]] as const)
          .filter((x): x is readonly [Parsed, string] => x[1] !== undefined);
        const values = pairs.map(([, v]) => v);
        const distinct = new Set(values);
        const input = values.some((v) => typed.some((t) => t && (v === t || v.includes(t))));
        const src = input ? undefined : values.map((v) => tokenFor(name, v)).find(Boolean);
        const from = input || src ? undefined : pairs.map(([p, v]) => linkFor(p, v)).find(Boolean);
        const volatile =
          !input &&
          values.some((v) => looksSecret(v, 20)) &&
          (distinct.size === values.length || values.length === 1);
        params.push({
          name,
          location,
          varies: distinct.size > 1,
          input,
          volatile: volatile && !src && !from,
          ...(src ? { tokenSource: src.label, suggestedToken: src.token } : {}),
          ...(from ? { from } : {}),
          samples: [...distinct]
            .slice(0, 3)
            .map((v) =>
              SECRET_FIELD.test(name) || src || looksSecret(v, 20)
                ? maskValue(v)
                : scrubText(v.length > 60 ? `${v.slice(0, 60)}…` : v, c.redact),
            ),
        });
      }
    };
    first.segments.forEach((seg, i) => {
      const values = list.map((p) => p.segments[i] ?? "");
      if (
        new Set(values).size > 1 ||
        ID_SEGMENT.test(seg) ||
        typed.includes(decodeURIComponent(seg))
      ) {
        const input = values.some((v) => typed.includes(decodeURIComponent(v)));
        const from = input
          ? undefined
          : list.map((p, k) => linkFor(p, decodeURIComponent(values[k] ?? ""))).find(Boolean);
        params.push({
          name: `path[${i}]`,
          location: "path",
          varies: new Set(values).size > 1,
          input,
          volatile: false,
          ...(from ? { from } : {}),
          samples: [...new Set(values)].slice(0, 3).map((v) => scrubText(v, c.redact)),
        });
      }
    });
    addParams("query", (p) => p.query);
    addParams("body", (p) => p.body);
    addParams("header", (p) => p.headers);
    const okResp = list.find((p) => p.data !== undefined);
    const triggeredBy = [
      ...new Set(
        list
          .map((p) => c.actions.filter((a) => a.at <= p.at + 50).at(-1)?.label)
          .filter((l): l is string => Boolean(l)),
      ),
    ];
    const tplPath = first.segments.map((s, i) =>
      params.some((p) => p.name === `path[${i}]`) ? `{path[${i}]}` : s,
    );
    endpoints.push({
      id: `e${li + 1}`,
      method: first.e.request.method,
      urlTemplate: `${first.url.origin}/${tplPath.join("/")}`,
      kind: first.graphql
        ? "graphql"
        : first.responseFormat === "html"
          ? "html"
          : first.responseFormat.startsWith("json")
            ? "json"
            : "other",
      ...(first.operationName ? { operationName: first.operationName } : {}),
      count: list.length,
      statuses: [...new Set(list.map((p) => p.e.response.status))],
      params,
      ...(first.bodyFormat ? { bodyFormat: first.bodyFormat } : {}),
      responseFormat: first.responseFormat,
      ...(okResp
        ? { responseShape: shapeOf(okResp.data), sample: sampleOf(okResp.data, c.redact) }
        : {}),
      triggeredBy,
      examples: list.slice(0, 2).map((p) => redactUrl(p.e.request.url, c.redact)),
      draft: draftRequest(first, params, typed, isSafe, isSafeId),
    });
  });
  const others = new Map<string, number>();
  for (const p of parsed) {
    if (origins.has(p.url.origin) || TELEMETRY.test(p.url.pathname)) continue;
    const rt = (p.e._resourceType ?? "").toLowerCase();
    if (p.responseFormat.startsWith("json") || rt === "xhr" || rt === "fetch")
      others.set(p.url.origin, (others.get(p.url.origin) ?? 0) + 1);
  }
  return {
    captureId: c.captureId,
    site: c.site,
    createdAt: new Date().toISOString(),
    endpoints,
    webmcpTools: c.webmcpTools,
    ignored: parsed.length - kept.length,
    otherOrigins: [...others]
      .map(([origin, count]) => ({ origin, count }))
      .sort((a, b) => b.count - a.count),
  };
}

/**
 * True when a value may be written to the catalogue as it is: no live cookie value, nothing the
 * redactor would scrub (account names, emails, phone numbers, long ids) and no token-like run.
 */
function safeText(s: string, c: CatalogInput): boolean {
  if (!safeId(s, c) || scrubText(s, c.redact) !== s) return false;
  return !(s.match(SECRETISH_RUN) ?? []).some(
    (run) => !/^https?:/.test(run) && !run.includes("/") && looksSecret(run, 24),
  );
}

/** For identifiers (doc ids, query hashes) that look random by design: no cookie value or account name. */
function safeId(s: string, c: CatalogInput): boolean {
  if (c.cookies.some((k) => k.value.length >= 8 && s.includes(k.value))) return false;
  return !(c.redact.account ?? []).some((a) => a.length >= 2 && s.includes(a));
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * A regex that reads the value from a page's HTML: the stable text before it (a key such as
 * "pageToken":"), then a capture of the value's characters. The prefix starts at a word boundary,
 * must be safe to write out, and the regex must find exactly this value first.
 */
function regexFor(
  value: string,
  pages: string[],
  isSafe: (s: string) => boolean,
): string | undefined {
  for (const html of pages) {
    const i = html.indexOf(value);
    if (i < 0) continue;
    const next = html[i + value.length] ?? "";
    const capture = /^[\w-]+$/.test(value)
      ? "([\\w-]+)"
      : next && !value.includes(next)
        ? `([^${next.replace(/[\]\\^-]/g, "\\$&")}]+)`
        : undefined;
    if (!capture) continue;
    for (const n of [8, 16, 24, 32]) {
      let start = Math.max(0, i - n);
      while (start > 0 && i - start < 48 && /\w/.test(html[start - 1] as string)) start--;
      const prefix = html.slice(start, i);
      if (!isSafe(prefix)) break;
      const pattern = escapeRegex(prefix) + capture;
      if (new RegExp(pattern).exec(html)?.[1] === value) return pattern;
    }
  }
  return undefined;
}

/** Values worth linking to a response: not booleans, not short numbers like page sizes. */
function linkable(v: string): boolean {
  if (v.length < 2 || v.length > 200 || /^(?:true|false|null)$/.test(v)) return false;
  return !/^\d+$/.test(v) || v.length >= 4;
}

/** The select path of the first leaf equal to value (strings exactly; numbers by their text). */
function findLeaf(data: unknown, value: string): string | undefined {
  let budget = 20_000;
  const walk = (v: unknown, path: string, depth: number): string | undefined => {
    if (--budget < 0 || depth > 12) return undefined;
    if (typeof v === "string") return v === value ? path : undefined;
    if (typeof v === "number") return value.length >= 4 && String(v) === value ? path : undefined;
    if (Array.isArray(v)) {
      for (const [i, x] of v.entries()) {
        const hit = walk(x, `${path}[${i}]`, depth + 1);
        if (hit) return hit;
      }
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (!/^[A-Za-z_$][\w$-]*$/.test(k) || ID_SEGMENT.test(k)) continue;
        const hit = walk(x, path ? `${path}.${k}` : k, depth + 1);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  return walk(data, "", 0);
}

type Slot =
  | { kind: "input"; name: string }
  | { kind: "token"; name: string }
  | { kind: "literal" }
  | { kind: "omit" };

/** Build the draft request strategy for one endpoint from its first captured request. */
function draftRequest(
  first: Parsed,
  params: ParamInfo[],
  typed: string[],
  isSafe: (s: string) => boolean,
  isSafeId: (s: string) => boolean,
): DraftRequest {
  const notes: string[] = [];
  const inputs: string[] = [];
  const tokens: Record<string, SuggestedToken> = {};
  const used = new Set<string>();
  const nameFor = (raw: string): string => {
    const base =
      (
        raw
          .split(/[.[\]]/)
          .filter(Boolean)
          .at(-1) ?? "value"
      )
        .replace(/\W/g, "_")
        .replace(/^(\d)/, "_$1") || "value";
    let n = base;
    for (let k = 2; used.has(n); k++) n = `${base}${k}`;
    used.add(n);
    return n;
  };
  const byKey = new Map(params.map((p) => [`${p.location}:${p.name}`, p]));
  const slot = (key: string, raw: string): Slot => {
    const p = byKey.get(key);
    const field = key.slice(key.indexOf(":") + 1);
    if (p?.input) {
      const name = nameFor(field);
      inputs.push(name);
      return { kind: "input", name };
    }
    if (p?.suggestedToken) {
      const name = nameFor(field);
      tokens[name] = p.suggestedToken;
      return { kind: "token", name };
    }
    if (p?.from) {
      const name = nameFor(field);
      inputs.push(name);
      notes.push(`${key} comes from ${p.from.endpoint} at ${p.from.path}: make it an input`);
      return { kind: "input", name };
    }
    if (p?.volatile) {
      notes.push(
        `left out volatile ${key}: if the request fails without it, the page computes it and the tool needs ui`,
      );
      return { kind: "omit" };
    }
    const literal = NOT_SECRET_KEY.test(field)
      ? isSafeId(raw)
      : !SECRET_FIELD.test(field) && isSafe(raw);
    if (raw.length <= 4000 && literal) {
      if (p?.varies)
        notes.push(`${key} varied between calls; kept the first value: check it with tryWithout`);
      return { kind: "literal" };
    }
    notes.push(`left out ${key}: it looks secret or personal; declare it as a token or an input`);
    return { kind: "omit" };
  };
  const ph = (s: Slot) =>
    s.kind === "token" ? `{{tokens.${s.name}}}` : `{{${s.kind === "input" ? s.name : ""}}}`;
  const OMIT = Symbol("omit");
  const templ = (s: Slot, value: unknown): unknown =>
    s.kind === "literal" ? value : s.kind === "omit" ? OMIT : ph(s);

  const url = `${first.url.origin}/${first.segments
    .map((seg, i) => {
      if (!byKey.has(`path:path[${i}]`)) return seg;
      const p = byKey.get(`path:path[${i}]`) as ParamInfo;
      const name = nameFor(`path${i}`);
      inputs.push(name);
      if (p.from)
        notes.push(
          `path:path[${i}] comes from ${p.from.endpoint} at ${p.from.path}: make it an input`,
        );
      return `{{${name}}}`;
    })
    .join("/")}${first.segments.length && first.url.pathname.endsWith("/") ? "/" : ""}`;
  const query: Record<string, unknown> = {};
  for (const [k, v] of first.query) {
    const t = templ(slot(`query:${k}`, v), v);
    if (t !== OMIT) query[k] = t;
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of first.headers) {
    const t = templ(slot(`header:${k}`, v), v);
    if (t !== OMIT) headers[k] = t as string;
  }
  let body: DraftRequest["strategy"]["request"]["body"];
  if (first.bodyFormat === "json") {
    const rebuild = (v: unknown, path: string): unknown => {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v)) {
          const r = rebuild(x, path ? `${path}.${k}` : k);
          if (r !== OMIT) out[k] = r;
        }
        return out;
      }
      return templ(slot(`body:${path}`, typeof v === "string" ? v : JSON.stringify(v)), v);
    };
    body = { json: rebuild(first.json, "") };
  } else if (first.bodyFormat === "form") {
    const form: Record<string, unknown> = {};
    for (const [k, v] of first.body) {
      const nested = jsonObject(v);
      if (nested !== undefined && typed.some((t) => v.includes(t))) {
        // GraphQL variables sent as a JSON string: template the typed leaves inside it.
        const inner = (x: unknown, key: string): unknown => {
          if (Array.isArray(x)) return x.map((xx) => inner(xx, key));
          if (x && typeof x === "object")
            return Object.fromEntries(Object.entries(x).map(([kk, xx]) => [kk, inner(xx, kk)]));
          if (typeof x === "string" && typed.includes(x)) {
            const name = nameFor(key);
            inputs.push(name);
            return `{{${name}}}`;
          }
          return x;
        };
        const json = inner(nested, k);
        if (isSafe(JSON.stringify(json))) form[k] = { json };
        else
          notes.push(
            `left out body:${k}: it looks secret or personal; declare it as a token or an input`,
          );
        continue;
      }
      const t = templ(slot(`body:${k}`, v), v);
      if (t !== OMIT) form[k] = t;
    }
    body = { form };
  } else if (first.bodyFormat === "text")
    notes.push("the body is plain text: write request.body.text by hand");
  const format = first.responseFormat;
  if (format === "html")
    notes.push("the response is html: add extract.js that reads doc and returns JSON");
  else notes.push("add select to shape the response (see responseShape)");
  return {
    strategy: {
      kind: "request",
      request: {
        method: first.e.request.method,
        url,
        ...(Object.keys(query).length ? { query } : {}),
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(body ? { body } : {}),
      },
      response: { format },
    },
    tokens,
    inputs,
    notes,
  };
}

function jsonObject(v: string): unknown {
  if (!/^\s*[[{]/.test(v)) return undefined;
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
}

/** The compact catalogue view returned by builder_probe_stop (details via builder_endpoint). */
export function summarize(cat: Catalog) {
  return {
    captureId: cat.captureId,
    endpoints: cat.endpoints.map((e) => ({
      id: e.id,
      method: e.method,
      urlTemplate: e.urlTemplate,
      kind: e.kind,
      ...(e.operationName ? { operationName: e.operationName } : {}),
      count: e.count,
      statuses: e.statuses,
      inputs: e.params.filter((p) => p.input).map((p) => `${p.location}:${p.name}`),
      volatile: e.params.filter((p) => p.volatile).map((p) => `${p.location}:${p.name}`),
      tokens: e.params
        .filter((p) => p.tokenSource)
        .map((p) => `${p.location}:${p.name} ← ${p.tokenSource}`),
      links: e.params
        .filter((p) => p.from)
        .map((p) => `${p.location}:${p.name} ← ${p.from?.endpoint} ${p.from?.path}`),
      triggeredBy: e.triggeredBy,
    })),
    webmcpTools: cat.webmcpTools,
    ignored: cat.ignored,
    otherOrigins: cat.otherOrigins,
  };
}
