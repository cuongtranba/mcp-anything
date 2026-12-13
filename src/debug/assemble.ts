import { arch, platform, release } from "node:os";
import { join } from "node:path";
import { McpaError } from "../errors.ts";
import { BUNDLED_SITES_DIR } from "../manifest/store.ts";
import { findSecrets, scrubText } from "../redact.ts";
import type { Runtime } from "../runtime.ts";
import { lineDiff } from "../util/diff.ts";
import { VERSION } from "../version.ts";
import type { FailureRecord } from "./reports.ts";

export interface ClientInfo {
  name: string;
  version: string;
}

export interface PreparedReport {
  record: FailureRecord;
  title: string;
  /** The issue body for a new report. */
  body: string;
  /** The comment posted instead when an issue with the same signature already exists. */
  comment: string;
}

async function versions(
  rt: Runtime,
  siteId: string,
  client?: ClientInfo,
): Promise<[string, string][]> {
  const ua = (await rt.sessions.profile(siteId)).userAgent ?? "";
  return [
    ["mcp-anything", VERSION],
    ["agent-browser", await rt.browser.version().catch(() => "unknown")],
    ["Bun", Bun.version],
    ["Chrome", /Chrome\/([\d.]+)/.exec(ua)?.[1] ?? "unknown"],
    ["OS", `${platform()} ${release()} ${arch()}`],
    ...(client ? ([["MCP client", `${client.name} ${client.version}`]] as [string, string][]) : []),
  ];
}

/** Diff of a user manifest against the bundled manifest of the same id and version. */
async function bundledDiff(
  rt: Runtime,
  rec: FailureRecord,
  account: string[],
): Promise<string | undefined> {
  const site = rt.store.get(rec.site.id);
  if (site?.source !== "user") return undefined;
  const bundled = Bun.file(join(BUNDLED_SITES_DIR, rec.site.id, "manifest.json"));
  if (!(await bundled.exists())) return undefined;
  const b = (await bundled.json()) as { site?: { version?: string } };
  if (b.site?.version !== rec.site.version) return undefined;
  const diff = lineDiff(JSON.stringify(b, null, 2), JSON.stringify(site.manifest, null, 2));
  return scrubText(diff, { account });
}

/** The account's username and display name, which redaction replaces with <me>. */
export function accountNames(account: Record<string, unknown> | undefined): string[] {
  return Object.values(account ?? {}).filter((v): v is string => typeof v === "string");
}

const fence = (lang: string, text: string) => `\`\`\`${lang}\n${text}\n\`\`\``;

/**
 * Values that must never appear in anything that leaves the machine: the site's live cookies (from
 * the running session and from the saved state, decrypted only inside the browser), cached tokens
 * and the state key.
 */
export async function liveSecrets(rt: Runtime, siteId: string): Promise<string[]> {
  const out = new Set<string>([rt.stateKey, ...rt.executor.tokenValues(siteId)]);
  const sessions = [rt.sessions.runtimeSession(siteId)].filter((s) => rt.browser.hasLaunch(s));
  const scan = `${rt.sessions.runtimeSession(siteId)}-scan`;
  if (await rt.sessions.hasState(siteId)) {
    rt.browser.setLaunch(scan, { state: rt.sessions.encryptedStateFile(siteId) });
    sessions.push(scan);
  }
  try {
    for (const s of sessions) {
      const data = await rt.browser.cmd<{ cookies: { value: string }[] }>(s, ["cookies"]);
      for (const c of data.cookies) out.add(c.value);
    }
  } catch (e) {
    throw new McpaError(
      "REPORT_BLOCKED",
      `could not read the live cookies to check the report for secrets (${e instanceof Error ? e.message : e}); not shown`,
    );
  } finally {
    if (sessions.includes(scan)) await rt.browser.close(scan);
  }
  return [...out].filter((v) => v.length >= 8);
}

/** Build the report for a recorded failure, then run the fail-closed secret scan (SPEC §10.2 step 6). */
export async function prepareReport(
  rt: Runtime,
  reportId: string,
  client?: ClientInfo,
): Promise<PreparedReport> {
  const rec = await rt.reports.get(reportId);
  if (!rec)
    throw new McpaError(
      "NOT_FOUND",
      `no report "${reportId}"; call mcpa_report with action "list"`,
    );
  const profile = await rt.sessions.profile(rec.site.id);
  const account = accountNames(profile.account);
  const f = rec.failure;
  const summary = (f.message.split("\n")[0] ?? "").slice(0, 100);
  const title = `[${rec.site.id}/${rec.tool}] ${f.errorClass}: ${summary}`;
  const vs = await versions(rt, rec.site.id, client);
  const versionTable = [
    "| Component | Version |",
    "| --- | --- |",
    ...vs.map(([k, v]) => `| ${k} | ${v} |`),
  ].join("\n");
  const failure = [
    `- **Tool:** \`${rec.mcpTool}\``,
    `- **Strategy:** ${f.strategy ?? "none"}`,
    `- **Failed at:** \`${f.where ?? "unknown"}\``,
    `- **Error:** \`${f.errorClass}\`${f.status !== undefined ? ` (HTTP ${f.status})` : ""}`,
    `- **Message:** ${f.message}`,
    `- **Seen:** ${rec.count} time(s) on ${rec.reportId.slice(0, 8)}`,
    ...(rec.tried.length
      ? [
          "- **Strategies tried before it:**",
          ...rec.tried.map(
            (t) => `  - ${t.kind} (strategy ${t.strategyIndex}): \`${t.errorClass}\` ${t.message}`,
          ),
        ]
      : []),
  ].join("\n");
  const manifest = [
    `- **Site:** \`${rec.site.id}\` ${rec.site.version} (${rec.site.source}), hash \`${rec.site.hash.slice(0, 12)}\``,
  ];
  const diff = await bundledDiff(rt, rec, account);
  if (diff)
    manifest.push(
      "",
      "<details><summary>Diff against the bundled manifest</summary>",
      "",
      fence("diff", diff),
      "",
      "</details>",
    );
  const repro = [
    fence("sh", `mcp-anything eval ${rec.site.id} --tools ${rec.tool}`),
    "",
    `Tool call (values masked): \`${rec.mcpTool} ${JSON.stringify(rec.input)}\``,
  ].join("\n");
  const sig = `mcpa-sig: ${rec.signature}`;
  const body = [
    "_Filed with `mcp-anything report` after the user previewed it. Values are redacted._",
    "## Failure",
    failure,
    "## Versions",
    versionTable,
    "## Manifest",
    manifest.join("\n"),
    "## Repro",
    repro,
    "## Redacted trace (last call)",
    fence("jsonl", rec.trace.slice(-200).join("\n")),
    "",
    sig,
  ].join("\n\n");
  const comment = [
    "Another occurrence of this failure.",
    failure,
    versionTable,
    manifest[0],
    sig,
  ].join("\n\n");
  const hits = findSecrets([title, body, comment].join("\n"), await liveSecrets(rt, rec.site.id));
  if (hits.length) {
    console.error(
      `mcp-anything: report ${reportId} blocked: it contains ${hits.length} live secret value(s)`,
    );
    throw new McpaError(
      "REPORT_BLOCKED",
      "the report contains a live cookie, token or key value, so it is not shown or filed. This is a redaction bug in mcp-anything; the report stays only on this machine.",
    );
  }
  return { record: rec, title, body, comment };
}
