import { chmod, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { sha256 } from "../util/hash.ts";
import { VERSION } from "../version.ts";
import type { CallTrace } from "./trace.ts";

export interface FailureRecord {
  /** <yyyymmdd>-<signature>: one report per signature per day. */
  reportId: string;
  signature: string;
  count: number;
  firstAt: string;
  lastAt: string;
  site: { id: string; version: string; hash: string; source: string };
  tool: string;
  mcpTool: string;
  failure: {
    errorClass: string;
    message: string;
    strategy?: string;
    where?: string;
    status?: number;
  };
  /** Strategies that failed before the final error (messages scrubbed). */
  tried: {
    strategyIndex: number;
    kind: string;
    errorClass: string;
    message: string;
    where?: string;
  }[];
  /** Masked input of the last call. */
  input: Record<string, string>;
  /** Redacted trace of the last call, as JSON lines. */
  trace: string[];
}

export interface SignatureParts {
  site: string;
  tool: string;
  strategy?: string;
  errorClass: string;
  /** The raw failing step or endpoint template; only its hash leaves the machine. */
  where?: string;
  status?: number;
}

function statusBucket(status: number | undefined): string {
  return status === undefined ? "none" : `${Math.floor(status / 100)}xx`;
}

/** SPEC §10.4: stable across timestamps, ids and values, which never enter it. */
export function signatureOf(p: SignatureParts): string {
  const majorMinor = VERSION.split(".").slice(0, 2).join(".");
  return sha256(
    [
      p.site,
      p.tool,
      p.strategy ?? "none",
      p.errorClass,
      p.where ?? "",
      statusBucket(p.status),
      majorMinor,
    ].join("\u0000"),
  ).slice(0, 12);
}

const REPORT_ID = /^\d{8}-[0-9a-f]{12}$/;

/** Local failure reports (already redacted) and debug traces under the mcp-anything home. */
export class ReportStore {
  constructor(
    private readonly dir: string,
    private readonly tracesDir: string,
  ) {}

  path(reportId: string, ext = "json"): string {
    if (!REPORT_ID.test(reportId)) throw new Error(`bad report id ${reportId}`);
    return join(this.dir, `${reportId}.${ext}`);
  }

  async record(
    sig: SignatureParts,
    r: Omit<FailureRecord, "reportId" | "signature" | "count" | "firstAt" | "lastAt">,
  ): Promise<FailureRecord> {
    const signature = signatureOf(sig);
    const now = new Date();
    const reportId = `${now.toISOString().slice(0, 10).replaceAll("-", "")}-${signature}`;
    const prev = await this.get(reportId);
    const rec: FailureRecord = {
      ...r,
      reportId,
      signature,
      count: (prev?.count ?? 0) + 1,
      firstAt: prev?.firstAt ?? now.toISOString(),
      lastAt: now.toISOString(),
    };
    await this.writePrivate(this.path(reportId), JSON.stringify(rec, null, 2));
    return rec;
  }

  async get(reportId: string): Promise<FailureRecord | undefined> {
    if (!REPORT_ID.test(reportId)) return undefined;
    const f = Bun.file(this.path(reportId));
    return (await f.exists()) ? ((await f.json()) as FailureRecord) : undefined;
  }

  /** Most recent first. */
  async list(): Promise<FailureRecord[]> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const recs: FailureRecord[] = [];
    for (const n of names) {
      const id = n.replace(/\.json$/, "");
      if (n.endsWith(".json") && REPORT_ID.test(id)) {
        const r = await this.get(id);
        if (r) recs.push(r);
      }
    }
    return recs.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }

  /** Debug mode: every call's trace, already redacted. */
  async writeTrace(trace: CallTrace): Promise<string> {
    const day = join(this.tracesDir, trace.startedAt.slice(0, 10));
    await mkdir(day, { recursive: true, mode: 0o700 });
    const header = JSON.stringify({
      callId: trace.id,
      site: trace.site,
      tool: trace.tool.name,
      startedAt: trace.startedAt,
    });
    const path = join(day, `${trace.id}.jsonl`);
    await this.writePrivate(path, `${[header, ...trace.lines(1000)].join("\n")}\n`);
    return path;
  }

  async writePrivate(path: string, content: string): Promise<void> {
    await Bun.write(path, content);
    await chmod(path, 0o600);
  }
}
