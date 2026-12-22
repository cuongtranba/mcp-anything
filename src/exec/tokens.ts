import type { BrowserDriver } from "../browser/driver.ts";
import { McpaError } from "../errors.ts";
import type { Manifest, Token } from "../manifest/schema.ts";
import { getPath } from "../manifest/select.ts";
import { renderRequest } from "../manifest/template.ts";
import { pageFetch, parseBody } from "./page-fetch.ts";

const DEFAULT_TTL_S = 300;

/** Resolves dynamic values (CSRF tokens, modhashes) from the live session; never persisted. */
export class TokenCache {
  private readonly cache = new Map<string, { value: string; at: number }>();

  constructor(
    private readonly browser: BrowserDriver,
    private readonly m: Manifest,
  ) {}

  invalidate(): void {
    this.cache.clear();
  }

  /** Current token values, for the secret scan before a report leaves the machine. */
  values(): string[] {
    return [...this.cache.values()].map((c) => c.value);
  }

  async resolve(session: string, names: string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const name of new Set(names)) {
      const def = this.m.tokens[name];
      if (!def) throw new McpaError("TOKEN_FAILED", `unknown token "${name}"`, { preSend: true });
      const hit = this.cache.get(name);
      if (hit && Date.now() - hit.at < (def.ttlSeconds ?? DEFAULT_TTL_S) * 1000) {
        out[name] = hit.value;
        continue;
      }
      let value = await this.read(session, def).catch(() => undefined);
      if (
        value === undefined &&
        (def.from === "meta" || def.from === "regex" || def.from === "eval")
      ) {
        await this.browser.cmd(session, ["open", this.m.site.startUrl]);
        value = await this.read(session, def).catch(() => undefined);
      }
      if (value === undefined || value === "")
        throw new McpaError("TOKEN_FAILED", `could not read token "${name}" from the page`, {
          preSend: true,
        });
      this.cache.set(name, { value, at: Date.now() });
      out[name] = value;
    }
    return out;
  }

  private async read(session: string, t: Token): Promise<string | undefined> {
    switch (t.from) {
      case "cookie": {
        const data = await this.browser.cmd<{ cookies: { name: string; value: string }[] }>(
          session,
          ["cookies"],
        );
        return data.cookies.find((c) => c.name === t.name)?.value;
      }
      case "meta":
        return str(
          await this.browser.evaluate(
            session,
            `((n) => document.querySelector('meta[name="' + CSS.escape(n) + '"]')?.content ?? null)(${JSON.stringify(t.name)})`,
          ),
        );
      case "eval":
        return str(await this.browser.evaluate(session, `(async () => { ${t.js} })()`));
      case "regex": {
        const html = await this.browser.evaluate<string>(
          session,
          "document.documentElement.outerHTML",
        );
        return new RegExp(t.pattern).exec(html)?.[t.group];
      }
      case "request": {
        const res = await pageFetch(this.browser, session, renderRequest(t.request, {}), 20_000);
        if (res.status >= 400) return undefined;
        return str(getPath(parseBody(res, t.response.format), t.select));
      }
    }
  }
}

function str(v: unknown): string | undefined {
  return v === undefined || v === null ? undefined : String(v);
}
