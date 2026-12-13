import { randomBytes } from "node:crypto";
import { type ClientInfo, prepareReport } from "../debug/assemble.ts";
import { executeFiling, planFiling, REPO } from "../debug/filing.ts";
import { McpaError } from "../errors.ts";
import type { Runtime } from "../runtime.ts";
import { sha256 } from "../util/hash.ts";
import { fail, objectSchema, ok, requireString, type ToolDef } from "./tooldef.ts";

export interface ReportDeps {
  rt: Runtime;
  client(): ClientInfo | undefined;
  /** Ask the user directly (MCP elicitation) when the client supports it; undefined otherwise. */
  confirm(message: string): Promise<boolean | undefined>;
}

const TOKEN_TTL_MS = 15 * 60_000;

/** mcpa_report: preview a redacted bug report, and file it only with the token of a confirmed preview. */
export function reportTool(d: ReportDeps): ToolDef {
  const { rt } = d;
  const tokens = new Map<string, { reportId: string; hash: string; expires: number }>();
  return {
    name: "mcpa_report",
    description: `Bug reports for failed tool calls (a failing call returns a reportId). "list" shows recent local reports. "preview" returns the exact redacted title and text that would be posted to github.com/${REPO}, and a confirmToken: show both to the user and ask. Only after the user confirms, call "file" with that confirmToken. Nothing is ever filed without it.`,
    inputSchema: objectSchema(
      {
        action: { type: "string", enum: ["list", "preview", "file"] },
        reportId: { type: "string" },
        confirmToken: { type: "string", description: "From the preview the user confirmed" },
        dryRun: {
          type: "boolean",
          description: "Return what filing would run, without running it",
        },
      },
      ["action"],
    ),
    annotations: {
      title: "Bug report",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async run(args) {
      try {
        if (args.action === "list") {
          const recs = await rt.reports.list();
          return ok({
            reports: recs.slice(0, 20).map((r) => ({
              reportId: r.reportId,
              tool: r.mcpTool,
              errorClass: r.failure.errorClass,
              count: r.count,
              lastAt: r.lastAt,
            })),
          });
        }
        const id = requireString(args, "reportId");
        const prepared = await prepareReport(rt, id, d.client());
        const plan = await planFiling(prepared, rt.paths.reports);
        const hash = sha256(
          JSON.stringify([plan.mode, plan.title, plan.text, plan.duplicateOf?.number]),
        );
        if (args.action === "preview") {
          const confirmToken = randomBytes(12).toString("hex");
          tokens.set(confirmToken, { reportId: id, hash, expires: Date.now() + TOKEN_TTL_MS });
          return ok({
            reportId: id,
            count: prepared.record.count,
            filing: {
              mode: plan.mode,
              ...(plan.duplicateOf ? { duplicateOf: plan.duplicateOf } : {}),
              ...(plan.command ? { command: plan.command } : {}),
            },
            title: plan.title,
            text: plan.text,
            confirmToken,
            next:
              plan.mode === "gh-comment"
                ? `An issue with this signature exists (${plan.duplicateOf?.url}); filing adds the text above as a comment. Show it to the user and file only if they confirm.`
                : "Show the user the title and text above exactly. File only if they confirm.",
          });
        }
        if (args.action !== "file")
          throw new McpaError("INPUT_INVALID", "action must be list, preview or file");
        const token = typeof args.confirmToken === "string" ? args.confirmToken : "";
        const tk = tokens.get(token);
        if (!tk || tk.reportId !== id || tk.expires < Date.now())
          throw new McpaError(
            "REPORT_UNCONFIRMED",
            'filing needs the confirmToken of a preview of this report that the user confirmed; call action "preview" first',
          );
        tokens.delete(token);
        if (tk.hash !== hash)
          throw new McpaError(
            "REPORT_UNCONFIRMED",
            "the report changed since it was previewed (a new occurrence, or a matching issue appeared); preview it again",
          );
        if (args.dryRun === true)
          return ok({
            filed: false,
            dryRun: true,
            mode: plan.mode,
            ...(plan.command ? { command: plan.command } : {}),
            ...(plan.url ? { url: plan.url } : {}),
            ...(plan.localReport ? { localReport: plan.localReport } : {}),
          });
        const yes = await d.confirm(`File this bug report on github.com/${REPO}?\n\n${plan.title}`);
        if (yes === false) return ok({ filed: false, reason: "the user declined" });
        if (plan.localReport) await rt.reports.writePrivate(plan.localReport, prepared.body);
        const r = await executeFiling(plan, (p, t) => rt.reports.writePrivate(p, t));
        return ok({
          filed: true,
          mode: plan.mode,
          ...r,
          ...(plan.localReport
            ? {
                localReport: plan.localReport,
                note: "The trace was cut to fit the URL; attach this file to the issue.",
              }
            : {}),
        });
      } catch (e) {
        return fail(e);
      }
    },
  };
}
