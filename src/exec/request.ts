import { McpaError } from "../errors.ts";
import type { RequestStrategy } from "../manifest/schema.ts";
import { select } from "../manifest/select.ts";
import { collectPlaceholders, renderRequest } from "../manifest/template.ts";
import type { ExecContext } from "./context.ts";
import { type PageResponse, pageFetch, parseBody } from "./page-fetch.ts";
import { checkSignals } from "./signals.ts";

type RequestStrategyT = (typeof RequestStrategy)["_output"];

/** The data the extract script made of an html response. */
function extracted(res: PageResponse): unknown {
  const e = res.extracted;
  if (!e || e.error !== undefined)
    throw new McpaError(
      "SELECT_MISMATCH",
      `extract failed on the html response: ${e?.error ?? "no extract script"}`,
    );
  return e.value;
}

/** Replay the site's own request from inside the page, then shape the response. */
export async function runRequestStrategy(
  x: ExecContext,
  s: RequestStrategyT,
  input: Record<string, unknown>,
): Promise<unknown> {
  const tokenNames = collectPlaceholders(s.request)
    .filter((n) => n.startsWith("tokens."))
    .map((n) => n.slice(7));
  const where = `${s.request.method} ${s.request.url}`;
  for (let attempt = 0; ; attempt++) {
    const tokens = tokenNames.length ? await x.tokens.resolve(x.session, tokenNames) : {};
    const rendered = renderRequest(s.request, { ...input, tokens });
    let res: Awaited<ReturnType<typeof pageFetch>>;
    const started = Date.now();
    try {
      res = await pageFetch(
        x.browser,
        x.session,
        rendered,
        x.requestTimeoutMs,
        s.response.format === "html" && s.extract ? { js: s.extract.js, params: input } : undefined,
      );
    } catch (e) {
      const err = e as McpaError;
      throw new McpaError(err.errorClass ?? "REQUEST_FAILED", err.message, {
        where,
        preSend: false,
      });
    }
    x.trace?.add("request", {
      endpoint: x.trace.where(where),
      status: res.status,
      ms: Date.now() - started,
    });
    await checkSignals(x.manifest, x.sessions, {
      status: res.status,
      url: res.url,
      text: res.text,
    });
    // A 403 with tokens usually means a stale CSRF token; the site rejected it, so retrying is safe.
    if (res.status === 403 && tokenNames.length && attempt === 0) {
      x.tokens.invalidate();
      continue;
    }
    // The site asked us to slow down: falling back to the UI would only send more traffic.
    if (res.status === 429) {
      throw new McpaError(
        "RATE_LIMITED",
        `${x.manifest.site.name} is rate limiting this session (HTTP 429 from ${where}); wait before calling it again`,
        { where, status: 429, preSend: true },
      );
    }
    if (res.status >= 400) {
      throw new McpaError("REQUEST_FAILED", `${where} returned HTTP ${res.status}`, {
        where,
        status: res.status,
        // 4xx: the site rejected the request, so nothing was applied.
        preSend: res.status < 500,
      });
    }
    try {
      const body =
        s.response.format === "html" ? extracted(res) : parseBody(res, s.response.format);
      x.trace?.add("response", { shape: x.trace.shape(body) });
      return select(body, s.select);
    } catch (e) {
      const err = e as McpaError;
      throw new McpaError(err.errorClass, err.message, {
        ...err.detail,
        where,
        status: res.status,
        preSend: false,
      });
    }
  }
}
