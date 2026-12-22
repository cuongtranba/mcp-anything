import Ajv, { type ValidateFunction } from "ajv";
import type { Sessions } from "../auth/sessions.ts";
import type { BrowserDriver } from "../browser/driver.ts";
import { SiteLimiter } from "../browser/limiter.ts";
import type { CallTrace } from "../debug/trace.ts";
import { McpaError, STOPPING, type StrategyFailure, toMcpaError } from "../errors.ts";
import type { Manifest, ToolSpec } from "../manifest/schema.ts";
import type { ExecContext } from "./context.ts";
import { runRequestStrategy } from "./request.ts";
import { TokenCache } from "./tokens.ts";
import { runUiStrategy } from "./ui.ts";

export interface CallResult {
  output: unknown;
  strategy: "request" | "ui";
  strategyIndex: number;
  /** Strategies that failed before the one that answered (non-empty means a fallback happened). */
  failures: StrategyFailure[];
}

export interface ExecutorOptions {
  requestTimeoutMs?: number;
  stepTimeoutMs?: number;
}

const ajv = new Ajv({ strict: false, useDefaults: true, allErrors: true });

/** Runs manifest tools: input checks, pacing, strategy order, fallback and write safety. */
export class Executor {
  private readonly limiters = new Map<string, SiteLimiter>();
  private readonly tokens = new Map<string, { m: Manifest; cache: TokenCache }>();
  private readonly validators = new WeakMap<object, ValidateFunction>();

  constructor(
    readonly sessions: Sessions,
    private readonly o: ExecutorOptions = {},
  ) {}

  /** Forget cached tokens for a site (after a new login). */
  resetSite(siteId: string): void {
    this.tokens.delete(siteId);
  }

  /** Live token values for a site (for the report secret scan). */
  tokenValues(siteId: string): string[] {
    return this.tokens.get(siteId)?.cache.values() ?? [];
  }

  async call(
    m: Manifest,
    toolName: string,
    rawInput: unknown,
    opts: {
      strategyIndex?: number;
      /** Run in this browser session (the builder's probe) instead of the site's own. */
      on?: { browser: BrowserDriver; session: string };
      trace?: CallTrace;
    } = {},
  ): Promise<CallResult> {
    const tool = m.tools.find((t) => t.name === toolName);
    if (!tool) throw new McpaError("NOT_FOUND", `${m.site.id} has no tool "${toolName}"`);
    const input = structuredClone((rawInput ?? {}) as Record<string, unknown>);
    const validIn = this.validator(tool.input);
    if (!validIn(input))
      throw new McpaError("INPUT_INVALID", ajv.errorsText(validIn.errors, { dataVar: "input" }), {
        preSend: true,
      });
    const isWrite = tool.effect !== "read";
    const limiter = this.limiter(m);
    const trace = opts.trace;
    return limiter.run(isWrite, async () => {
      const on = opts.on ?? {
        browser: this.sessions.browser,
        session: await this.sessions.ensure(m),
      };
      const stopObserving = trace
        ? on.browser.observe(on.session, (e) => trace.command(e))
        : undefined;
      try {
        return await this.attempt(m, tool, input, on, isWrite, opts.strategyIndex, trace);
      } finally {
        stopObserving?.();
      }
    });
  }

  private async attempt(
    m: Manifest,
    tool: ToolSpec,
    input: Record<string, unknown>,
    { browser, session }: { browser: BrowserDriver; session: string },
    isWrite: boolean,
    strategyIndex: number | undefined,
    trace: CallTrace | undefined,
  ): Promise<CallResult> {
    const toolName = tool.name;
    {
      await this.sessions.ensureOnOrigin(m, session, browser);
      const ctx: ExecContext = {
        browser,
        sessions: this.sessions,
        manifest: m,
        tool,
        session,
        tokens: this.tokenCache(m, browser),
        trace,
        requestTimeoutMs: this.o.requestTimeoutMs ?? 30_000,
        stepTimeoutMs: this.o.stepTimeoutMs ?? 20_000,
      };
      const order =
        strategyIndex !== undefined ? [strategyIndex] : tool.strategies.map((_, i) => i);
      const failures: StrategyFailure[] = [];
      let last: McpaError | undefined;
      for (const i of order) {
        const s = tool.strategies[i];
        if (!s) throw new McpaError("NOT_FOUND", `${toolName} has no strategy ${i}`);
        trace?.add("strategy", { index: i, kind: s.kind });
        try {
          const output =
            s.kind === "request"
              ? await runRequestStrategy(ctx, s, input)
              : await runUiStrategy(ctx, s.steps, input);
          const validOut = this.validator(tool.output);
          if (!validOut(output))
            throw new McpaError(
              "OUTPUT_INVALID",
              ajv.errorsText(validOut.errors, { dataVar: "output" }),
              {
                strategy: s.kind,
              },
            );
          await this.sessions.maybeResave(m).catch(() => undefined);
          trace?.add("strategy-ok", { index: i });
          return { output, strategy: s.kind, strategyIndex: i, failures };
        } catch (e) {
          const err = toMcpaError(e);
          err.detail.strategy ??= s.kind;
          trace?.error(err);
          if (trace?.screenshotPath && s.kind === "ui")
            await browser.cmd(session, ["screenshot", trace.screenshotPath]).catch(() => undefined);
          if (STOPPING.has(err.errorClass)) {
            err.failures = failures;
            throw err;
          }
          if (isWrite && !err.detail.preSend) {
            const unknown = new McpaError(
              "OUTCOME_UNKNOWN",
              `${toolName} may or may not have been applied (${err.message}). Check with a read tool before retrying.`,
              { ...err.detail },
            );
            unknown.failures = failures;
            throw unknown;
          }
          failures.push({
            strategyIndex: i,
            kind: s.kind,
            errorClass: err.errorClass,
            message: err.message,
            where: err.detail.where,
            status: err.detail.status,
          });
          last = err;
          await this.sessions.ensureOnOrigin(m, session, browser).catch(() => undefined);
        }
      }
      const final = last ?? new McpaError("STEP_FAILED", "no strategy ran");
      final.failures = failures;
      throw final;
    }
  }

  private validator(schema: ToolSpec["input"]): ValidateFunction {
    let v = this.validators.get(schema);
    if (!v) {
      v = ajv.compile(schema);
      this.validators.set(schema, v);
    }
    return v;
  }

  private limiter(m: Manifest): SiteLimiter {
    let l = this.limiters.get(m.site.id);
    if (!l) {
      l = new SiteLimiter(m.limits);
      this.limiters.set(m.site.id, l);
    }
    return l;
  }

  private tokenCache(m: Manifest, browser: BrowserDriver): TokenCache {
    const hit = this.tokens.get(m.site.id);
    if (hit && hit.m === m) return hit.cache;
    const cache = new TokenCache(browser, m);
    this.tokens.set(m.site.id, { m, cache });
    return cache;
  }
}
