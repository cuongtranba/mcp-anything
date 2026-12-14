import {
  maskValue,
  type RedactContext,
  redactUrl,
  SECRET_FIELD,
  sampleOf,
  scrubText,
  shapeOf,
} from "../redact.ts";
import { looksSecret } from "../util/entropy.ts";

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
  tokenSource?: string;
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
}

export interface Catalog {
  captureId: string;
  site: string;
  createdAt: string;
  endpoints: CatalogEndpoint[];
  webmcpTools: { name: string; description: string; inputSchema: unknown; readOnly: boolean }[];
  /** Number of entries dropped as telemetry, static assets or third-party. */
  ignored: number;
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
  return {
    e,
    url,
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
  const tokenSource = (value: string): string | undefined => {
    if (value.length < 8) return undefined;
    const cookie = c.cookies.find((k) => k.value === value);
    if (cookie) return `cookie:${cookie.name}`;
    const meta = c.metas.find((m) => m.content === value);
    return meta ? `meta:${meta.name}` : undefined;
  };
  const endpoints: CatalogEndpoint[] = [];
  let n = 0;
  for (const list of groups.values()) {
    const first = list[0] as Parsed;
    const params: ParamInfo[] = [];
    const addParams = (
      location: ParamInfo["location"],
      pick: (p: Parsed) => [string, string][],
    ) => {
      const names = new Set(list.flatMap((p) => pick(p).map(([k]) => k)));
      for (const name of names) {
        const values = list
          .map((p) => pick(p).find(([k]) => k === name)?.[1])
          .filter((v): v is string => v !== undefined);
        const distinct = new Set(values);
        const input = values.some((v) => typed.some((t) => t && (v === t || v.includes(t))));
        const volatile =
          !input &&
          values.some((v) => looksSecret(v, 20)) &&
          (distinct.size === values.length || values.length === 1);
        const src = values.map(tokenSource).find(Boolean);
        params.push({
          name,
          location,
          varies: distinct.size > 1,
          input,
          volatile: volatile && !src,
          tokenSource: src,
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
        params.push({
          name: `path[${i}]`,
          location: "path",
          varies: new Set(values).size > 1,
          input: values.some((v) => typed.includes(decodeURIComponent(v))),
          volatile: false,
          samples: [...new Set(values)].slice(0, 3).map((v) => scrubText(v, c.redact)),
        });
      }
    });
    addParams("query", (p) => p.query);
    addParams("body", (p) => p.body);
    addParams("header", (p) => p.headers);
    const okResp = list.find((p) => p.e.response.status < 400 && p.e.response.content.text);
    let responseShape: unknown;
    let sample: unknown;
    if (okResp && (okResp.responseFormat === "json" || okResp.responseFormat === "json-xssi")) {
      try {
        const data = JSON.parse(
          (okResp.e.response.content.text ?? "").replace(/^\)\]\}'[^\n]*\n?/, ""),
        );
        responseShape = shapeOf(data);
        sample = sampleOf(data, c.redact);
      } catch {
        // not JSON after all
      }
    }
    const triggeredBy = [
      ...new Set(
        list
          .map((p) => {
            const t = Date.parse(p.e.startedDateTime);
            return c.actions.filter((a) => a.at <= t + 50).at(-1)?.label;
          })
          .filter((l): l is string => Boolean(l)),
      ),
    ];
    const tplPath = first.segments.map((s, i) =>
      params.some((p) => p.name === `path[${i}]`) ? `{path[${i}]}` : s,
    );
    endpoints.push({
      id: `e${++n}`,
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
      ...(responseShape !== undefined ? { responseShape, sample } : {}),
      triggeredBy,
      examples: list.slice(0, 2).map((p) => redactUrl(p.e.request.url, c.redact)),
    });
  }
  return {
    captureId: c.captureId,
    site: c.site,
    createdAt: new Date().toISOString(),
    endpoints,
    webmcpTools: c.webmcpTools,
    ignored: parsed.length - kept.length,
  };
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
      triggeredBy: e.triggeredBy,
    })),
    webmcpTools: cat.webmcpTools,
    ignored: cat.ignored,
  };
}
