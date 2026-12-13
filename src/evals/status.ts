import { join } from "node:path";
import type { Paths } from "../paths.ts";

export type ToolStatus = "unverified" | "verified" | "degraded" | "failing";

export interface StrategyResult {
  strategyIndex: number;
  kind: string;
  passed: boolean;
  cases: { name: string; passed: boolean; error?: string; failedAssertions?: string[] }[];
}

export interface ToolRecord {
  status: ToolStatus;
  lastEvalAt?: string;
  strategies?: StrategyResult[];
  degraded?: { at: string; strategyIndex: number; errorClass: string; where?: string };
}

interface SiteRecord {
  manifestHash: string;
  tools: Record<string, ToolRecord>;
}

/** Eval results and tool status per site, keyed by manifest hash: a changed manifest is unverified. */
export class StatusStore {
  constructor(private readonly p: Paths) {}

  private file(siteId: string) {
    return Bun.file(join(this.p.evals, `${siteId}.json`));
  }

  async read(siteId: string, manifestHash: string): Promise<Record<string, ToolRecord>> {
    const f = this.file(siteId);
    if (!(await f.exists())) return {};
    const rec = (await f.json()) as SiteRecord;
    return rec.manifestHash === manifestHash ? rec.tools : {};
  }

  async status(siteId: string, manifestHash: string, tool: string): Promise<ToolStatus> {
    return (await this.read(siteId, manifestHash))[tool]?.status ?? "unverified";
  }

  async update(
    siteId: string,
    manifestHash: string,
    tool: string,
    fn: (r: ToolRecord) => ToolRecord,
  ): Promise<ToolRecord> {
    const tools = await this.read(siteId, manifestHash);
    const next = fn(tools[tool] ?? { status: "unverified" });
    tools[tool] = next;
    await Bun.write(this.file(siteId), `${JSON.stringify({ manifestHash, tools }, null, 2)}\n`);
    return next;
  }

  /** A live call hit a structural failure in its primary strategy. */
  async markDegraded(
    siteId: string,
    manifestHash: string,
    tool: string,
    d: NonNullable<ToolRecord["degraded"]>,
  ): Promise<void> {
    await this.update(siteId, manifestHash, tool, (r) => ({
      ...r,
      status: r.status === "verified" || r.status === "degraded" ? "degraded" : r.status,
      degraded: d,
    }));
  }
}
