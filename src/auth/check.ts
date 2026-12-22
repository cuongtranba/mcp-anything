import type { BrowserDriver } from "../browser/driver.ts";
import { pageFetch, parseBody } from "../exec/page-fetch.ts";
import type { Manifest } from "../manifest/schema.ts";
import { getPath } from "../manifest/select.ts";
import { renderRequest } from "../manifest/template.ts";

export interface CheckResult {
  ok: boolean;
  account?: Record<string, unknown>;
}

const nonEmpty = (v: unknown) =>
  v !== undefined && v !== null && v !== "" && v !== false && !(Array.isArray(v) && v.length === 0);

/** Run the manifest's logged-in check in a session whose page is already on a site origin. */
export async function runAuthCheck(
  browser: BrowserDriver,
  session: string,
  m: Manifest,
): Promise<CheckResult> {
  const check = m.auth?.check;
  if (!check) return { ok: true };
  if ("request" in check) {
    const res = await pageFetch(browser, session, renderRequest(check.request, {}), 20_000);
    if (res.status < 200 || res.status >= 300) return { ok: false };
    let data: unknown;
    try {
      data = parseBody(res, check.response.format);
    } catch {
      return { ok: false };
    }
    if (!nonEmpty(getPath(data, check.select))) return { ok: false };
    const account: Record<string, unknown> = {};
    for (const [k, p] of Object.entries(check.account ?? {})) account[k] = getPath(data, p);
    return { ok: true, account };
  }
  if (check.url) await browser.cmd(session, ["open", check.url]);
  const v = await browser.evaluate(session, `(async () => { ${check.js} })()`);
  // An object result is both the verdict and the account (its string fields).
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const account = Object.fromEntries(
      Object.entries(v).filter(([, x]) => typeof x === "string" && x !== ""),
    );
    return Object.keys(account).length ? { ok: true, account } : { ok: false };
  }
  return { ok: nonEmpty(v) };
}
