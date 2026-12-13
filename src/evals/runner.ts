import { isDeepStrictEqual } from "node:util";
import { McpaError } from "../errors.ts";
import type { Assertion, EvalCase, TemplateValue, ToolSpec } from "../manifest/schema.ts";
import { getPath } from "../manifest/select.ts";
import type { LoadedSite } from "../manifest/store.ts";
import { renderValue } from "../manifest/template.ts";
import type { Runtime } from "../runtime.ts";
import type { StrategyResult, ToolStatus } from "./status.ts";

export interface EvalOptions {
  tools?: string[];
  /** Run evals of write and destructive tools (they post for real, then clean up). */
  writes?: boolean;
  /** Only re-run tools that are degraded or failing. */
  drift?: boolean;
}

export interface ToolEvalResult {
  tool: string;
  status: ToolStatus;
  strategies: StrategyResult[];
  skipped?: string;
  /** Items a failed cleanup may have left behind on the site. */
  leftovers?: string[];
}

function nonEmpty(v: unknown): boolean {
  return v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);
}

/** Check assertions against a value; returns the failures as readable messages. */
export function checkAssertions(
  value: unknown,
  asserts: Assertion[],
  ctx: Record<string, unknown>,
): string[] {
  const failures: string[] = [];
  for (const a of asserts) {
    const v = getPath(value, a.path);
    const all = Array.isArray(v) && a.path.includes("[]") ? v : [v];
    const fail = (msg: string) => failures.push(`${a.path}: ${msg}`);
    if (a.minItems !== undefined && !(Array.isArray(v) && v.length >= a.minItems))
      fail(`expected at least ${a.minItems} items, got ${Array.isArray(v) ? v.length : typeof v}`);
    if (a.maxItems !== undefined && !(Array.isArray(v) && v.length <= a.maxItems))
      fail(`expected at most ${a.maxItems} items`);
    if (a.nonEmpty && !(nonEmpty(v) && all.every(nonEmpty))) fail("expected a non-empty value");
    if (a.equals !== undefined) {
      const want = renderValue(a.equals as TemplateValue, ctx);
      if (!isDeepStrictEqual(v, want))
        fail(`expected ${JSON.stringify(want)}, got ${JSON.stringify(v)}`);
    }
    if (a.contains !== undefined) {
      const want = String(renderValue(a.contains, ctx));
      const ok = Array.isArray(v)
        ? v.some((x) => String(x).includes(want))
        : String(v ?? "").includes(want);
      if (!ok) fail(`expected to contain ${JSON.stringify(want)}`);
    }
    if (a.matches !== undefined) {
      const re = new RegExp(a.matches);
      if (!all.every((x) => typeof x === "string" && re.test(x)))
        fail(`expected to match /${a.matches}/`);
    }
    if (a.type !== undefined) {
      const t = (x: unknown) => (x === null ? "null" : Array.isArray(x) ? "array" : typeof x);
      if (!all.every((x) => t(x) === a.type)) fail(`expected type ${a.type}`);
    }
  }
  return failures;
}

/**
 * Prove tools work: every eval case runs against each strategy alone, so a fallback is proven
 * as well as the primary path. Results are stored per manifest hash.
 */
export async function runEvals(
  rt: Runtime,
  site: LoadedSite,
  o: EvalOptions = {},
): Promise<ToolEvalResult[]> {
  const m = site.manifest;
  const id = m.site.id;
  const records = await rt.status.read(id, site.hash);
  const account = (await rt.sessions.profile(id)).account ?? {};
  const runId = `run-${Date.now().toString(36)}`;
  const results: ToolEvalResult[] = [];
  /** Strategy indices of tools exercised only as cleanup, and whether any of those calls failed. */
  const cleanupUse = new Map<string, { used: Set<number>; failed: boolean }>();

  const selected = m.tools.filter((t) => {
    if (o.tools?.length && !o.tools.includes(t.name)) return false;
    if (o.drift) return ["degraded", "failing"].includes(records[t.name]?.status ?? "");
    return true;
  });

  for (const tool of selected) {
    if (tool.effect !== "read" && !o.writes) {
      results.push({
        tool: tool.name,
        status: records[tool.name]?.status ?? "unverified",
        strategies: [],
        skipped: "write evals need writes: true",
      });
      continue;
    }
    if (!tool.evals.length) {
      results.push({
        tool: tool.name,
        status: records[tool.name]?.status ?? "unverified",
        strategies: [],
        skipped: "no evals",
      });
      continue;
    }
    const strategies: StrategyResult[] = [];
    const leftovers: string[] = [];
    for (const [si, s] of tool.strategies.entries()) {
      const cases: StrategyResult["cases"] = [];
      for (const c of tool.evals) {
        cases.push(
          await runCase(
            rt,
            site,
            tool,
            si,
            c,
            { run: { id: runId }, account },
            cleanupUse,
            leftovers,
          ),
        );
      }
      strategies.push({
        strategyIndex: si,
        kind: s.kind,
        passed: cases.every((x) => x.passed),
        cases,
      });
    }
    const passed = strategies.filter((s) => s.passed).length;
    const status: ToolStatus =
      passed === strategies.length ? "verified" : passed === 0 ? "failing" : "degraded";
    await rt.status.update(id, site.hash, tool.name, () => ({
      status,
      lastEvalAt: new Date().toISOString(),
      strategies,
    }));
    results.push({
      tool: tool.name,
      status,
      strategies,
      ...(leftovers.length ? { leftovers } : {}),
    });
  }

  for (const [name, use] of cleanupUse) {
    const tool = m.tools.find((t) => t.name === name);
    if (!tool || tool.evals.length || results.some((r) => r.tool === name && !r.skipped)) continue;
    const allUsed = tool.strategies.every((_, i) => use.used.has(i));
    const status: ToolStatus = use.failed ? "failing" : allUsed ? "verified" : "unverified";
    await rt.status.update(id, site.hash, name, () => ({
      status,
      lastEvalAt: new Date().toISOString(),
    }));
    const prev = results.findIndex((r) => r.tool === name);
    const entry = {
      tool: name,
      status,
      strategies: [],
      skipped: "covered as another eval's cleanup",
    };
    if (prev >= 0) results[prev] = entry;
    else results.push(entry);
  }
  return results;
}

async function runCase(
  rt: Runtime,
  site: LoadedSite,
  tool: ToolSpec,
  strategyIndex: number,
  c: EvalCase,
  base: Record<string, unknown>,
  cleanupUse: Map<string, { used: Set<number>; failed: boolean }>,
  leftovers: string[],
): Promise<StrategyResult["cases"][number]> {
  const m = site.manifest;
  const input = renderValue(c.input, base) as Record<string, unknown>;
  let result: unknown;
  const failedAssertions: string[] = [];
  let error: string | undefined;
  try {
    result = (await rt.executor.call(m, tool.name, input, { strategyIndex })).output;
    const ctx = { ...base, input, result };
    failedAssertions.push(...checkAssertions(result, c.expect, ctx));
    if (c.verify) {
      const vin = renderValue(c.verify.input, ctx) as Record<string, unknown>;
      const v = (await rt.executor.call(m, c.verify.tool, vin)).output;
      failedAssertions.push(
        ...checkAssertions(v, c.verify.expect, ctx).map((f) => `verify ${c.verify?.tool}: ${f}`),
      );
    }
  } catch (e) {
    error = e instanceof McpaError ? `${e.errorClass}: ${e.message}` : String(e);
  }
  if (c.cleanup && result !== undefined) {
    const cin = renderValue(c.cleanup.input, { ...base, input, result }) as Record<string, unknown>;
    const use = cleanupUse.get(c.cleanup.tool) ?? { used: new Set<number>(), failed: false };
    cleanupUse.set(c.cleanup.tool, use);
    try {
      const r = await rt.executor.call(m, c.cleanup.tool, cin);
      use.used.add(r.strategyIndex);
    } catch (e) {
      use.failed = true;
      const what = `${c.cleanup.tool} ${JSON.stringify(cin)}`;
      leftovers.push(what);
      error = `${error ? `${error}; ` : ""}cleanup failed (${what}): ${(e as Error).message}`;
    }
  }
  const passed = !error && failedAssertions.length === 0;
  return {
    name: c.name,
    passed,
    ...(error ? { error } : {}),
    ...(failedAssertions.length ? { failedAssertions } : {}),
  };
}
