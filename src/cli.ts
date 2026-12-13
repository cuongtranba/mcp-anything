#!/usr/bin/env bun
import { prepareReport } from "./debug/assemble.ts";
import { executeFiling, planFiling, REPO } from "./debug/filing.ts";
import { toMcpaError } from "./errors.ts";
import { runEvals } from "./evals/runner.ts";
import { ManifestStore } from "./manifest/store.ts";
import { defaultHome, ensureHome, pathsFor } from "./paths.ts";
import { createRuntime } from "./runtime.ts";
import { serve } from "./server/server.ts";
import { VERSION } from "./version.ts";

const USAGE = `mcp-anything ${VERSION}

Usage: mcp-anything <command> [options]

Commands:
  serve [--all] [--no-builder] [--debug]
                                 Run the MCP server on stdio (--debug writes redacted traces)
  trust <site> [--yes]           Review a user manifest's scripts and origins, then trust it
  eval <site> [--tools a,b] [--writes] [--drift]
                                 Prove a site's tools work and update their status
  report [<id>] [--dry-run]      List bug reports, or preview one and file it after you confirm
  --version, -v                  Print the version
  --help, -h                     Show this help
`;

function flag(argv: string[], name: string): boolean {
  return argv.includes(name);
}

async function trust(argv: string[]): Promise<number> {
  const id = argv.find((a) => !a.startsWith("-"));
  if (!id) {
    console.error("Usage: mcp-anything trust <site> [--yes]");
    return 2;
  }
  const p = pathsFor(defaultHome());
  await ensureHome(p);
  const store = await new ManifestStore(p).load();
  const site = store.get(id);
  if (!site) {
    const broken = store.broken.find((b) => b.path.includes(`/${id}/`));
    console.error(
      broken
        ? `${id} has an invalid manifest:\n${JSON.stringify(broken.issues, null, 2)}`
        : `No site "${id}".`,
    );
    return 1;
  }
  const m = site.manifest;
  const lines = [
    `Site: ${m.site.name} (${m.site.id} ${m.site.version}) from ${site.path}`,
    `Origins: ${m.site.origins.join(", ")}`,
  ];
  const writes = m.tools.filter((t) => t.effect !== "read").map((t) => `${t.name} (${t.effect})`);
  lines.push(`Write tools: ${writes.length ? writes.join(", ") : "none"}`);
  lines.push("Page scripts (run inside your logged-in session):");
  for (const t of m.tools)
    for (const [i, s] of t.strategies.entries())
      if (s.kind === "ui")
        for (const step of s.steps)
          if ("extract" in step && "js" in step.extract)
            lines.push(`--- ${t.name} strategy ${i}\n${step.extract.js}`);
  for (const [name, tk] of Object.entries(m.tokens))
    if (tk.from === "eval") lines.push(`--- token ${name}\n${tk.js}`);
  if (m.auth && "js" in m.auth.check) lines.push(`--- auth check\n${m.auth.check.js}`);
  console.log(lines.join("\n"));
  if (!flag(argv, "--yes")) {
    const answer = prompt("Trust this manifest? [y/N]");
    if (answer?.trim().toLowerCase() !== "y") {
      console.log("Not trusted.");
      return 1;
    }
  }
  await store.trust(id);
  console.log(`Trusted ${id}.`);
  return 0;
}

function option(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function evalCmd(argv: string[]): Promise<number> {
  const id = argv.find((a, i) => !a.startsWith("-") && argv[i - 1] !== "--tools");
  if (!id) {
    console.error("Usage: mcp-anything eval <site> [--tools a,b] [--writes] [--drift]");
    return 2;
  }
  const rt = await createRuntime({ sessionPrefix: "mcpa-cli" });
  try {
    const site = rt.store.get(id);
    if (!site) {
      console.error(`No site "${id}".`);
      return 1;
    }
    if (!site.trusted) {
      console.error(`${id} is not trusted; run: mcp-anything trust ${id}`);
      return 1;
    }
    const results = await runEvals(rt, site, {
      tools: option(argv, "--tools")?.split(","),
      writes: flag(argv, "--writes"),
      drift: flag(argv, "--drift"),
    });
    let bad = false;
    for (const r of results) {
      console.log(`${r.status.padEnd(10)} ${r.tool}${r.skipped ? ` (skipped: ${r.skipped})` : ""}`);
      for (const s of r.strategies) {
        console.log(`  ${s.passed ? "pass" : "FAIL"} strategy ${s.strategyIndex} (${s.kind})`);
        for (const c of s.cases.filter((x) => !x.passed))
          console.log(
            `    - ${c.name}: ${[c.error, ...(c.failedAssertions ?? [])].filter(Boolean).join("; ")}`,
          );
      }
      for (const l of r.leftovers ?? []) console.log(`  LEFTOVER: ${l}`);
      if (!r.skipped && r.status !== "verified") bad = true;
    }
    return bad ? 1 : 0;
  } finally {
    await rt.sessions.shutdown();
  }
}

async function reportCmd(argv: string[]): Promise<number> {
  const id = argv.find((a) => !a.startsWith("-"));
  const rt = await createRuntime({ sessionPrefix: "mcpa-cli" });
  try {
    if (!id) {
      const recs = await rt.reports.list();
      if (!recs.length) console.log("No reports.");
      for (const r of recs)
        console.log(
          `${r.reportId}  ${r.mcpTool}  ${r.failure.errorClass}  x${r.count}  ${r.lastAt}`,
        );
      return 0;
    }
    const prepared = await prepareReport(rt, id);
    const plan = await planFiling(prepared, rt.paths.reports);
    const where =
      plan.mode === "gh-comment"
        ? `a comment on ${plan.duplicateOf?.url} (an issue with the same signature)`
        : plan.mode === "gh-create"
          ? `a new issue on github.com/${REPO} (with gh)`
          : `a prefilled new-issue page on github.com/${REPO} in your browser`;
    console.log(`This would be filed as ${where}:\n\nTitle: ${plan.title}\n\n${plan.text}\n`);
    if (flag(argv, "--dry-run")) {
      console.log(
        plan.command
          ? `Dry run: would run ${JSON.stringify(plan.command)}`
          : `Dry run: would open ${plan.url}`,
      );
      return 0;
    }
    const answer = prompt("File this report? [y/N]");
    if (answer?.trim().toLowerCase() !== "y") {
      console.log("Not filed.");
      return 0;
    }
    if (plan.localReport) await rt.reports.writePrivate(plan.localReport, prepared.body);
    const r = await executeFiling(plan, (p, t) => rt.reports.writePrivate(p, t));
    console.log(r.url ? `Filed: ${r.url}` : r.output);
    if (plan.localReport)
      console.log(`The trace was cut to fit the URL; attach ${plan.localReport} to the issue.`);
    return 0;
  } catch (e) {
    const err = toMcpaError(e);
    console.error(`${err.errorClass}: ${err.message}`);
    return 1;
  } finally {
    await rt.sessions.shutdown();
  }
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case "--version":
    case "-v":
      console.log(VERSION);
      return 0;
    case undefined:
    case "--help":
    case "-h":
      console.log(USAGE);
      return 0;
    case "serve":
      await serve({
        all: flag(rest, "--all"),
        builder: !flag(rest, "--no-builder"),
        debug: flag(rest, "--debug"),
      });
      return -1;
    case "trust":
      return trust(rest);
    case "eval":
      return evalCmd(rest);
    case "report":
      return reportCmd(rest);
    default:
      console.error(`Unknown command: ${command}\n\n${USAGE}`);
      return 2;
  }
}

if (import.meta.main) {
  const code = await main(Bun.argv.slice(2));
  if (code >= 0) process.exit(code);
}
