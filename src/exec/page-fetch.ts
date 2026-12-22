import type { BrowserDriver } from "../browser/driver.ts";
import { McpaError } from "../errors.ts";
import type { RenderedRequest } from "../manifest/template.ts";

export interface PageResponse {
  status: number;
  url: string;
  redirected: boolean;
  headers: Record<string, string>;
  text: string;
  /** What the extract script returned for an html response, or why it failed. */
  extracted?: { value?: unknown; error?: string };
}

/** A page script run on the response, parsed as an HTML document, inside the same page call. */
export interface HtmlExtract {
  js: string;
  params: unknown;
}

/**
 * Send a request from inside the page, so it carries the real browser's cookies, origin and TLS
 * fingerprint. The request is embedded only as a JSON literal; input never becomes JS source.
 * With extract, the response is parsed with DOMParser (its scripts never run) and handed to the
 * manifest's page script in the same call, so a server-rendered page becomes data without
 * navigating to it.
 */
export async function pageFetch(
  browser: BrowserDriver,
  session: string,
  req: RenderedRequest,
  timeoutMs = 30_000,
  extract?: HtmlExtract,
): Promise<PageResponse> {
  const payload = JSON.stringify({ ...req, timeoutMs, params: extract?.params ?? null });
  const extractFn = extract ? `async (doc, params) => { ${extract.js} \n}` : "null";
  const js = `(async (req, extract) => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), req.timeoutMs);
  try {
    const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body,
      credentials: "include", redirect: "follow", signal: ctl.signal });
    const text = await r.text();
    let extracted;
    if (extract) {
      try {
        const doc = new DOMParser().parseFromString(text, "text/html");
        if (!doc.querySelector("base")) {
          const base = doc.createElement("base");
          base.href = r.url;
          doc.head.prepend(base);
        }
        extracted = { value: await extract(doc, req.params) };
      } catch (e) {
        extracted = { error: String((e && e.message) || e) };
      }
    }
    return { status: r.status, url: r.url, redirected: r.redirected, headers: Object.fromEntries(r.headers), text, extracted };
  } catch (e) {
    return { error: e && e.name === "AbortError" ? "timeout" : String(e) };
  } finally { clearTimeout(timer); }
})(${payload}, ${extractFn})`;
  const res = await browser.evaluate<PageResponse | { error: string }>(session, js, {
    timeoutMs: timeoutMs + 15_000,
  });
  if (!res || "error" in res) {
    const reason = res && "error" in res ? res.error : "no result";
    throw new McpaError(
      "REQUEST_FAILED",
      `request ${req.method} ${new URL(req.url).pathname} failed: ${reason}`,
      {
        where: `${req.method} ${new URL(req.url).pathname}`,
      },
    );
  }
  return res;
}

/** Parse a response body by format; json-xssi strips the )]}' anti-JSON-hijacking prefix. */
export function parseBody(res: PageResponse, format: "json" | "json-xssi" | "text"): unknown {
  if (format === "text") return res.text;
  const text = format === "json-xssi" ? res.text.replace(/^\)\]\}'[^\n]*\n?/, "") : res.text;
  try {
    return JSON.parse(text);
  } catch {
    throw new McpaError(
      "SELECT_MISMATCH",
      `expected JSON but got ${res.headers["content-type"] ?? "unknown content"}`,
      {
        status: res.status,
      },
    );
  }
}
