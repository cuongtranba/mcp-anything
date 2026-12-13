import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { AgentBrowser } from "../src/index.ts";
import { type E2E, makeE2E, TEST_KEY } from "./e2e-env.ts";
import { fixtureManifest } from "./helpers.ts";
import { cli, connect } from "./mcp-client.ts";

/**
 * A deterministic stand-in for the gh CLI: logged in when the "logged-in" file exists, and
 * `issue list` prints list.json. Any other call (create, comment) fails, so no test files an issue.
 */
const FAKE_GH = `#!/bin/sh
dir="$(dirname "$0")"
case "$1 $2" in
  "auth status") [ -f "$dir/logged-in" ] && exit 0; echo "not logged in" >&2; exit 1 ;;
  "issue list") cat "$dir/list.json"; exit 0 ;;
esac
echo "unexpected gh call: $*" >&2
exit 3
`;

const REPO = "cuongtranba/mcp-anything";
const BEARER = randomBytes(24).toString("base64url");
const PII = ["alice", "alice.smith@example.com", "555-0134", "123456789", "n-1001-a", "n-2002-b"];

interface Preview {
  reportId: string;
  count: number;
  title: string;
  text: string;
  confirmToken: string;
  filing: { mode: string; command?: string[]; duplicateOf?: { number: number } };
}

let env: E2E;
let ghDir: string;
let ghEnv: Record<string, string>;
let c: Client;
let reportId: string;
/**
 * Plants cookies in the server's own browser session. It must use the server's driver settings:
 * agent-browser restarts a session's daemon when a client connects with different ones.
 */
let planter: AgentBrowser;
const plantCookie = (name: string, value: string) =>
  planter.cmd("mcpa-fixture", ["cookies", "set", name, value, "--url", env.fixture.origin]);

const call = (name: string, args: Record<string, unknown>) =>
  c.callTool({ name, arguments: args }) as Promise<{
    isError?: boolean;
    content: { text: string }[];
    structuredContent?: Record<string, unknown>;
    _meta?: Record<string, unknown>;
  }>;
const preview = async () => {
  const r = await call("mcpa_report", { action: "preview", reportId });
  expect(r.isError).toBeFalsy();
  return r.structuredContent as unknown as Preview;
};
const fileDry = async (p: Preview) =>
  (
    await call("mcpa_report", {
      action: "file",
      reportId,
      confirmToken: p.confirmToken,
      dryRun: true,
    })
  ).structuredContent as { dryRun: boolean; mode: string; command?: string[]; url?: string };

beforeAll(async () => {
  env = await makeE2E();
  ghDir = await mkdtemp(join(tmpdir(), "mcpa-gh-"));
  await Bun.write(join(ghDir, "gh"), FAKE_GH);
  await chmod(join(ghDir, "gh"), 0o755);
  await Bun.write(join(ghDir, "list.json"), "[]");
  await Bun.write(join(ghDir, "logged-in"), "");
  ghEnv = { MCPA_GH_BIN: join(ghDir, "gh") };
  planter = new AgentBrowser({
    configPath: env.paths.agentBrowserConfig,
    key: TEST_KEY,
    namespace: env.namespace,
    cwd: env.paths.home,
  });
  await env.login();
  // A page script that fails with page data in its message (inline state derived from cookies, the
  // CSRF token and personal data), the way a real extraction error can quote a page.
  const m = (await fixtureManifest(env.fixture.origin)) as { tools: unknown[] };
  m.tools.push({
    name: "render_note",
    description: "Render a note",
    effect: "read",
    input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    output: { type: "object" },
    strategies: [
      {
        kind: "ui",
        steps: [
          { open: `${env.fixture.origin}/profile` },
          {
            extract: {
              js: 'const csrf = document.querySelector("meta[name=csrf-token]")?.content; const prefs = window.__state.prefs; const bearer = (prefs.find((p) => p.startsWith("bearer=")) ?? "").slice(7); throw new Error("render failed for " + params.id + ": state " + JSON.stringify(prefs) + " Authorization: Bearer " + bearer + " csrf " + csrf + " " + document.querySelector(".me").textContent);',
            },
          },
        ],
      },
    ],
  });
  c = await connect(env.paths.home, ["--all", "--debug"], ghEnv);
  const w = await call("builder_write", { manifest: m });
  expect(w.structuredContent).toMatchObject({ written: true });
});
afterAll(async () => {
  await c?.close().catch(() => undefined);
  await env?.cleanup();
  await rm(ghDir, { recursive: true, force: true });
});

describe("bug reports", () => {
  test("a failing call returns a reportId, and repeats that differ only in values share it", async () => {
    const first = await call("fixture_render_note", { id: "n-1001-a" });
    expect(first.isError).toBe(true);
    expect(first.content[0]?.text).toStartWith("STEP_FAILED");
    reportId = String(first._meta?.["mcp-anything/reportId"]);
    expect(reportId).toMatch(/^\d{8}-[0-9a-f]{12}$/);
    expect(first.content[0]?.text).toContain(`reportId: ${reportId}`);

    // Plant a bearer token in a cookie the page script can read, then fail again with another id.
    await plantCookie("bearer", BEARER);
    const second = await call("fixture_render_note", { id: "n-2002-b" });
    expect(second._meta?.["mcp-anything/reportId"]).toBe(reportId);
    expect((await preview()).count).toBe(2);
  });

  test("no planted secret or personal value survives into the report or the debug traces", async () => {
    const p = await preview();
    const traceDir = join(env.paths.traces, new Date().toISOString().slice(0, 10));
    const traces = await Promise.all(
      (await readdir(traceDir))
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => Bun.file(join(traceDir, f)).text()),
    );
    expect(traces.length).toBeGreaterThanOrEqual(2);
    const planted = [BEARER, ...env.fixture.sessionIds(), ...env.fixture.csrfTokens(), ...PII];
    for (const text of [p.title, p.text, ...traces])
      for (const secret of planted) expect(text).not.toContain(secret);
    // The planted values did reach the failure message; redaction is what removed them.
    expect(p.text).toContain("Authorization: Bearer <redacted>");
    expect(p.text).toContain("Signed in as <me>");
    expect(p.text).toContain(`mcpa-sig: ${reportId.slice(9)}`);
    expect(p.text).toContain('fixture_render_note {"id":"<string:8>"}');
    expect(p.text).toContain("mcp-anything eval fixture --tools render_note");
    expect(p.title).toStartWith("[fixture/render_note] STEP_FAILED:");
  });

  test("filing is refused without the confirmToken of a preview of the same report", async () => {
    const none = await call("mcpa_report", { action: "file", reportId, dryRun: true });
    expect(none.content[0]?.text).toStartWith("REPORT_UNCONFIRMED");
    const p = await preview();
    const forged = await call("mcpa_report", {
      action: "file",
      reportId,
      confirmToken: "0".repeat(24),
      dryRun: true,
    });
    expect(forged.content[0]?.text).toStartWith("REPORT_UNCONFIRMED");
    expect((await fileDry(p)).dryRun).toBe(true);
    // A token works once.
    const again = await call("mcpa_report", {
      action: "file",
      reportId,
      confirmToken: p.confirmToken,
      dryRun: true,
    });
    expect(again.content[0]?.text).toStartWith("REPORT_UNCONFIRMED");
  });

  test("dry-run filing with gh logged in gives the exact gh issue create arguments", async () => {
    const p = await preview();
    expect(p.filing.mode).toBe("gh-create");
    const r = await fileDry(p);
    expect(r.command).toEqual([
      ghEnv.MCPA_GH_BIN as string,
      "issue",
      "create",
      "-R",
      REPO,
      "--title",
      p.title,
      "--body-file",
      join(env.paths.reports, `${reportId}.md`),
      "--label",
      "bug,auto-report",
    ]);
  });

  test("an existing issue with the same signature gets a comment instead of a new issue", async () => {
    await Bun.write(
      join(ghDir, "list.json"),
      JSON.stringify([{ number: 7, url: `https://github.com/${REPO}/issues/7` }]),
    );
    const p = await preview();
    expect(p.filing.mode).toBe("gh-comment");
    expect(p.text).toStartWith("Another occurrence of this failure.");
    expect((await fileDry(p)).command).toEqual([
      ghEnv.MCPA_GH_BIN as string,
      "issue",
      "comment",
      "7",
      "-R",
      REPO,
      "--body-file",
      join(env.paths.reports, `${reportId}.comment.md`),
    ]);
    await Bun.write(join(ghDir, "list.json"), "[]");
  });

  test("without a gh login, filing falls back to a prefilled issue URL under 7,500 characters", async () => {
    await rm(join(ghDir, "logged-in"));
    const p = await preview();
    expect(p.filing.mode).toBe("url");
    const r = await fileDry(p);
    expect(r.url).toStartWith(`https://github.com/${REPO}/issues/new?`);
    expect((r.url as string).length).toBeLessThanOrEqual(7500);
    const body = new URL(r.url as string).searchParams.get("body") ?? "";
    expect(body).toContain(`mcpa-sig: ${reportId.slice(9)}`);
    await Bun.write(join(ghDir, "logged-in"), "");
  });

  test("the CLI previews a report and files nothing unless the user answers y", async () => {
    const list = await cli(env.paths.home, ["report"], ghEnv);
    expect(list.out).toContain(reportId);
    const r = await cli(env.paths.home, ["report", reportId], ghEnv);
    expect(r.code).toBe(0);
    expect(r.out).toContain("[fixture/render_note] STEP_FAILED:");
    expect(r.out).toContain("Not filed.");
  });

  test("a report that would contain a live cookie value is blocked, not shown", async () => {
    // A low-entropy cookie value passes the text scrubbing; the fail-closed scan must still catch it.
    await plantCookie("pref", "midnight-garden-mode");
    await call("fixture_render_note", { id: "n-3003-c" });
    const r = await call("mcpa_report", { action: "preview", reportId });
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toStartWith("REPORT_BLOCKED");
    expect(r.content[0]?.text).not.toContain("midnight-garden-mode");
  });
});
