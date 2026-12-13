#!/usr/bin/env bun
import { prepareReport } from "./debug/assemble.ts";
import { executeFiling, planFiling, REPO } from "./debug/filing.ts";
import { MIN_AGENT_BROWSER, runDoctor } from "./doctor.ts";
import { toMcpaError } from "./errors.ts";
import { runEvals } from "./evals/runner.ts";
import {
  CLIENTS,
  type ClientId,
  configPathFor,
  installClaudeCode,
  installSkill,
  mergeConfig,
  printConfig,
} from "./install.ts";
import { ManifestStore } from "./manifest/store.ts";
import { defaultHome, ensureHome, pathsFor } from "./paths.ts";
import { createRuntime } from "./runtime.ts";
import { serve } from "./server/server.ts";
import { VERSION } from "./version.ts";

const USAGE = `mcp-anything ${VERSION}

Usage: mcp-anything <command> [options]

Commands:
  install --client claude-code|claude-desktop|cursor|print [--skill]
                                 Add mcp-anything to an MCP client (--skill also installs the
                                 builder skill for Claude Code)
  serve [--all] [--no-builder] [--debug]
                                 Run the MCP server on stdio (--debug writes redacted traces)
  login <site> [--from dia|chrome|<port>|<ws-url>] [--yes]
                                 Log in to a site in a browser window, or reuse the login of a
                                 browser you are signed in to (encrypted session)
  logout <site>                  Delete a site's saved session
  sites                          List sites, login state and tool status
  trust <site> [--yes]           Review a user manifest's scripts and origins, then trust it
  eval <site> [--tools a,b] [--writes] [--drift]
                                 Prove a site's tools work and update their status
  report [<id>] [--dry-run]      List bug reports, or preview one and file it after you confirm
  doctor                         Check agent-browser, Chrome, the keychain and saved state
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

const NOTICE = `Automating a website with your own account may break its terms of service (Meta,
Google and Reddit all restrict automated access) and can get your account restricted or banned.
mcp-anything acts as you, at human speed, and stops at the first security challenge. You are
responsible for how you use it.`;

async function install(argv: string[]): Promise<number> {
  const client = option(argv, "--client") as ClientId | undefined;
  if (!client || !CLIENTS.includes(client)) {
    console.error(`Usage: mcp-anything install --client ${CLIENTS.join("|")} [--skill]`);
    return 2;
  }
  console.log(`${NOTICE}\n`);
  try {
    if (client === "print") {
      console.log(`Add this to your MCP client's configuration:\n\n${printConfig()}`);
    } else {
      const r =
        client === "claude-code"
          ? await installClaudeCode()
          : await mergeConfig(configPathFor(client));
      console.log(r.message);
    }
    if (flag(argv, "--skill")) console.log((await installSkill()).message);
    console.log("\nNext: mcp-anything doctor, then restart the client.");
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

async function siteCmd(argv: string[], what: "login" | "logout"): Promise<number> {
  const id = argv.find((a, i) => !a.startsWith("-") && argv[i - 1] !== "--from");
  if (!id) {
    console.error(`Usage: mcp-anything ${what} <site>`);
    return 2;
  }
  const rt = await createRuntime({ sessionPrefix: "mcpa-cli" });
  try {
    const site = rt.store.get(id);
    if (!site) {
      console.error(`No site "${id}".`);
      return 1;
    }
    if (what === "logout") {
      await rt.sessions.logout(id);
      console.log(`Logged out of ${id}; its saved session is deleted.`);
      return 0;
    }
    if (!site.trusted) {
      console.error(`${id} is not trusted; run: mcp-anything trust ${id}`);
      return 1;
    }
    const profile = await rt.sessions.profile(id);
    if (!profile.termsAcceptedAt) {
      console.log(`${site.manifest.site.name}: ${NOTICE}`);
      if (!flag(argv, "--yes")) {
        const answer = prompt(
          `Use mcp-anything with your ${site.manifest.site.name} account? [y/N]`,
        );
        if (answer?.trim().toLowerCase() !== "y") {
          console.log("Not logged in.");
          return 1;
        }
      }
      await rt.sessions.updateProfile(id, { termsAcceptedAt: new Date().toISOString() });
    }
    const from = option(argv, "--from");
    if (!from)
      console.log(
        `Log in to ${site.manifest.site.name} in the browser window that opens (10 minutes)…`,
      );
    const p = from
      ? await rt.sessions.importLogin(site.manifest, from)
      : await rt.sessions.login(site.manifest, { headed: true });
    console.log(
      `Logged in${p.account ? ` as ${Object.values(p.account).join(" / ")}` : ""}. The session is saved encrypted.`,
    );
    return 0;
  } catch (e) {
    const err = toMcpaError(e);
    console.error(`${err.errorClass}: ${err.message}`);
    return 1;
  } finally {
    await rt.sessions.shutdown();
  }
}

async function sites(): Promise<number> {
  const rt = await createRuntime({ sessionPrefix: "mcpa-cli" });
  for (const s of rt.store.sites) {
    const id = s.manifest.site.id;
    const records = await rt.status.read(id, s.hash);
    const profile = await rt.sessions.profile(id);
    const login = (await rt.sessions.hasState(id)) ? (profile.status ?? "active") : "none";
    console.log(
      `${id} ${s.manifest.site.version} (${s.source}${s.trusted ? "" : ", untrusted"}) login: ${login}`,
    );
    for (const t of s.manifest.tools)
      console.log(
        `  ${(records[t.name]?.status ?? "unverified").padEnd(10)} ${t.name} (${t.effect})`,
      );
  }
  for (const b of rt.store.broken) console.log(`invalid manifest: ${b.path}`);
  if (!rt.store.sites.length) console.log("No sites.");
  return 0;
}

async function doctor(): Promise<number> {
  const p = pathsFor(defaultHome());
  await ensureHome(p);
  const checks = await runDoctor(p, process.env.MCPA_AGENT_BROWSER_BIN || "agent-browser");
  for (const c of checks)
    console.log(
      `${c.level === "ok" ? "ok  " : c.level === "warn" ? "warn" : "FAIL"} ${c.name.padEnd(13)} ${c.detail}`,
    );
  const failed = checks.filter((c) => c.level === "fail").length;
  console.log(
    failed
      ? `\n${failed} problem(s) found.`
      : `\nAll good (agent-browser ${MIN_AGENT_BROWSER}+ found).`,
  );
  return failed ? 1 : 0;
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
    case "install":
      return install(rest);
    case "login":
      return siteCmd(rest, "login");
    case "logout":
      return siteCmd(rest, "logout");
    case "sites":
      return sites();
    case "doctor":
      return doctor();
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
