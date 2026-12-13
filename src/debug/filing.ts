import { platform } from "node:os";
import { join } from "node:path";
import type { PreparedReport } from "./assemble.ts";

export const REPO = "cuongtranba/mcp-anything";
export const LABELS = "bug,auto-report";
export const MAX_URL = 7500;

export interface FilingPlan {
  mode: "gh-create" | "gh-comment" | "url";
  /** Exactly what gets posted: the issue body, or the comment for a duplicate. */
  title: string;
  text: string;
  duplicateOf?: { number: number; url: string };
  /** The gh command line that filing runs (gh modes). */
  command?: string[];
  /** The prefilled new-issue URL (url mode, when gh is not logged in). */
  url?: string;
  /** Set when the trace was cut to fit the URL: the local report to attach by hand. */
  localReport?: string;
}

function gh(): string {
  return process.env.MCPA_GH_BIN || "gh";
}

async function run(args: string[]): Promise<{ code: number; out: string }> {
  try {
    const proc = Bun.spawn([gh(), ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const code = await proc.exited;
    return { code, out: out || err };
  } catch (e) {
    return { code: 127, out: e instanceof Error ? e.message : String(e) };
  }
}

async function ghReady(): Promise<boolean> {
  return (await run(["auth", "status"])).code === 0;
}

async function findDuplicate(signature: string): Promise<FilingPlan["duplicateOf"]> {
  const r = await run([
    "issue",
    "list",
    "-R",
    REPO,
    "--search",
    `"mcpa-sig: ${signature}"`,
    "--state",
    "all",
    "--json",
    "number,url",
    "--limit",
    "1",
  ]);
  if (r.code !== 0) return undefined;
  try {
    return (JSON.parse(r.out) as { number: number; url: string }[])[0];
  } catch {
    return undefined;
  }
}

function issueUrl(title: string, body: string): string {
  return `https://github.com/${REPO}/issues/new?${new URLSearchParams({ title, body, labels: LABELS })}`;
}

/** Decide how a report would be filed; runs only read-only gh commands (auth status, issue list). */
export async function planFiling(p: PreparedReport, reportsDir: string): Promise<FilingPlan> {
  const id = p.record.reportId;
  if (await ghReady()) {
    const dup = await findDuplicate(p.record.signature);
    if (dup)
      return {
        mode: "gh-comment",
        title: p.title,
        text: p.comment,
        duplicateOf: dup,
        command: [
          gh(),
          "issue",
          "comment",
          String(dup.number),
          "-R",
          REPO,
          "--body-file",
          join(reportsDir, `${id}.comment.md`),
        ],
      };
    return {
      mode: "gh-create",
      title: p.title,
      text: p.body,
      command: [
        gh(),
        "issue",
        "create",
        "-R",
        REPO,
        "--title",
        p.title,
        "--body-file",
        join(reportsDir, `${id}.md`),
        "--label",
        LABELS,
      ],
    };
  }
  let text = p.body;
  let url = issueUrl(p.title, text);
  let localReport: string | undefined;
  if (url.length > MAX_URL) {
    localReport = join(reportsDir, `${id}.md`);
    text = text.replace(
      /## Redacted trace \(last call\)[\s\S]*?(?=\n\nmcpa-sig:)/,
      "## Redacted trace (last call)\n\n_Cut to fit a URL. The reporter can attach the full report file saved by mcp-anything._",
    );
    url = issueUrl(p.title, text);
    // Still too long (a huge manifest diff): cut the body, keeping the signature line.
    while (url.length > MAX_URL) {
      const sig = text.slice(text.lastIndexOf("mcpa-sig:"));
      text = `${text.slice(0, Math.floor(text.length * 0.8))}\n\n_(cut)_\n\n${sig}`;
      url = issueUrl(p.title, text);
    }
  }
  return { mode: "url", title: p.title, text, url, ...(localReport ? { localReport } : {}) };
}

/** File a confirmed report. Only called after the user confirmed the exact text. */
export async function executeFiling(
  plan: FilingPlan,
  write: (path: string, text: string) => Promise<void>,
): Promise<{ url?: string; output: string }> {
  if (plan.mode === "url") {
    const url = plan.url as string;
    const opener =
      platform() === "darwin"
        ? ["open", url]
        : platform() === "win32"
          ? ["cmd", "/c", "start", "", url]
          : ["xdg-open", url];
    const proc = Bun.spawn(opener, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    await proc.exited;
    return { url, output: "opened a prefilled issue in the browser; submit it there" };
  }
  const command = plan.command as string[];
  const bodyFile = command[command.indexOf("--body-file") + 1] as string;
  await write(bodyFile, plan.text);
  const r = await run(command.slice(1));
  if (r.code !== 0) throw new Error(`gh failed: ${r.out.trim().slice(0, 300)}`);
  const url = /https:\/\/github\.com\/\S+/.exec(r.out)?.[0];
  return { ...(url ? { url } : {}), output: r.out.trim() };
}
