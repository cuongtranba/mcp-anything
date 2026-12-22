#!/usr/bin/env bun
import { join } from "node:path";
import { getStateKey } from "./auth/keys.ts";
import { prepareReport } from "./debug/assemble.ts";
import { executeFiling, planFiling, REPO } from "./debug/filing.ts";
import { runDoctor } from "./doctor.ts";
import { toMcpaError } from "./errors.ts";
import { runEvals } from "./evals/runner.ts";
import {
  CLIENTS,
  type ClientId,
  CORE_ENTRY,
  configPathFor,
  installClaudeCode,
  installSkill,
  mergeConfig,
  printConfig,
  type ServerEntry,
} from "./install.ts";
import { ManifestStore } from "./manifest/store.ts";
import { defaultHome, ensureHome, pathsFor } from "./paths.ts";
import { createRuntime } from "./runtime.ts";
import { scaffoldCmd } from "./scaffold.ts";
import { DEFAULT_HTTP_PORT, serveHttp } from "./server/http.ts";
import { OAuthStore } from "./server/oauth.ts";
import { type ServeOptions, serve } from "./server/server.ts";
import { VERSION } from "./version.ts";

/**
 * The CLI of a site package (e.g. mcp-reddit, through runSite): every command applies to the
 * package's one site, whose manifest.json lives in dir.
 */
export interface SiteScope {
  dir: string;
  packageName: string;
  /** The package's command name, also its MCP server name. */
  bin: string;
  version: string;
  /** The id in manifest.json; undefined until the builder writes the manifest. */
  siteId?: string;
}

const USAGE = `mcp-anything ${VERSION}

Usage: mcp-anything <command> [options]

Commands:
  <url> [--agent claude|codex|none] [--goals "…"] [--id <site>] [--name <package>] [--dir <dir>] [--no-install]
                                 Start an MCP server for a website: create its site package
                                 (./mcp-<site>) from the template and open your agent there to build it
  install --client claude-code|claude-desktop|cursor|print [--skill]
                                 Add mcp-anything to an MCP client (--skill also installs the
                                 builder skill for Claude Code)
  serve [--all] [--no-builder] [--debug] [--login-view window|stream]
                                 Run the MCP server on stdio (--debug writes redacted traces)
  serve --http [--port 7331] [--host 127.0.0.1] [--public-url https://…] [--no-auth]
                                 Run it over Streamable HTTP at /mcp, with OAuth: clients you
                                 approve in the browser, with the code the server prints.
                                 Login links open a window here, or (--login-view stream, the
                                 default off loopback) show the login page live in the link
  clients [revoke &lt;client-id&gt;|all]
                                 List the HTTP clients you approved, or revoke their access
  login <site> [--from dia|chrome|<port>|<ws-url>] [--yes]
                                 Log in to a site in a browser window, or reuse the login of a
                                 browser you are signed in to (encrypted session)
  logout <site>                  Delete a site's saved session
  sites                          List sites, login state and tool status
  trust <site> [--yes]           Review a user manifest's scripts and origins, then trust it
  eval <site> [--tools a,b] [--writes] [--drift]
                                 Prove a site's tools work and update their status
  report [<id>] [--dry-run]      List bug reports, or preview one and file it after you confirm
  doctor                         Check Chrome, the keychain and saved state
  --version, -v                  Print the version
  --help, -h                     Show this help
`;

const siteUsage = (s: SiteScope) => `${s.bin} ${s.version} (mcp-anything ${VERSION})

Usage: ${s.bin} <command> [options]

Commands:
  serve [--all] [--builder] [--debug] [--login-view window|stream]
                                 Run the MCP server on stdio (--builder adds the builder tools)
  serve --http [--port 7331] [--host 127.0.0.1] [--public-url https://…] [--no-auth]
                                 Run it over Streamable HTTP at /mcp, with OAuth: clients you
                                 approve in the browser, with the code the server prints.
                                 Login links open a window here, or (--login-view stream, the
                                 default off loopback) show the login page live in the link
  clients [revoke &lt;client-id&gt;|all]
                                 List the HTTP clients you approved, or revoke their access
  install --client claude-code|claude-desktop|cursor|print
                                 Add ${s.bin} to an MCP client
  login [--from dia|chrome|<port>|<ws-url>] [--yes]
                                 Log in in a browser window, or reuse the login of a browser you
                                 are signed in to (encrypted session)
  logout                         Delete the saved session
  sites                          Show login state and tool status
  eval [--tools a,b] [--writes] [--drift]
                                 Prove the tools work and update their status
  report [<id>] [--dry-run]      List bug reports, or preview one and file it after you confirm
  doctor                         Check Chrome, the keychain and saved state
  --version, -v                  Print the version
  --help, -h                     Show this help
`;

/** The site a command applies to: the package's own site, or the first positional argument. */
function siteArg(argv: string[], valueFlags: string[], scope?: SiteScope): string | undefined {
  if (scope) return scope.siteId;
  return argv.find((a, i) => !a.startsWith("-") && !valueFlags.includes(argv[i - 1] ?? ""));
}

const runtimeFor = (scope?: SiteScope) =>
  createRuntime({ sessionPrefix: "mcpa-cli", ...(scope ? { siteDir: scope.dir } : {}) });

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

async function evalCmd(argv: string[], scope?: SiteScope): Promise<number> {
  const id = siteArg(argv, ["--tools"], scope);
  if (!id) {
    console.error(
      scope
        ? `${scope.dir} has no manifest.json yet; build it first`
        : "Usage: mcp-anything eval <site> [--tools a,b] [--writes] [--drift]",
    );
    return 2;
  }
  const rt = await runtimeFor(scope);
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

async function reportCmd(argv: string[], scope?: SiteScope): Promise<number> {
  const id = argv.find((a) => !a.startsWith("-"));
  const rt = await runtimeFor(scope);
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

async function install(argv: string[], scope?: SiteScope): Promise<number> {
  const client = option(argv, "--client") as ClientId | undefined;
  const bin = scope?.bin ?? "mcp-anything";
  if (!client || !CLIENTS.includes(client)) {
    console.error(
      `Usage: ${bin} install --client ${CLIENTS.join("|")}${scope ? "" : " [--skill]"}`,
    );
    return 2;
  }
  if (scope && flag(argv, "--skill")) {
    console.error("The builder skill comes with mcp-anything: mcp-anything install --skill");
    return 2;
  }
  const entry: ServerEntry = !scope
    ? CORE_ENTRY
    : Bun.isStandaloneExecutable
      ? { name: scope.bin, command: process.execPath, args: ["serve"] }
      : { name: scope.bin, command: "bunx", args: [scope.packageName, "serve"] };
  console.log(`${NOTICE}\n`);
  try {
    if (client === "print") {
      console.log(`Add this to your MCP client's configuration:\n\n${printConfig(entry)}`);
    } else {
      const r =
        client === "claude-code"
          ? await installClaudeCode(entry)
          : await mergeConfig(configPathFor(client), entry);
      console.log(r.message);
    }
    if (flag(argv, "--skill")) console.log((await installSkill()).message);
    // macOS asks once per executable before it may read the key: better now than when a client
    // starts the server with nobody watching. doctor explains a missing keychain.
    if (Bun.isStandaloneExecutable) await getStateKey().catch(() => undefined);
    console.log(`\nNext: ${bin} doctor, then restart the client.`);
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

async function siteCmd(
  argv: string[],
  what: "login" | "logout",
  scope?: SiteScope,
): Promise<number> {
  const id = siteArg(argv, ["--from"], scope);
  if (!id) {
    console.error(
      scope
        ? `${scope.dir} has no manifest.json yet; build it first`
        : `Usage: mcp-anything ${what} <site>`,
    );
    return 2;
  }
  const rt = await runtimeFor(scope);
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

async function sites(scope?: SiteScope): Promise<number> {
  const rt = await runtimeFor(scope);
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

async function serveCmd(argv: string[], scope?: SiteScope): Promise<number> {
  if (scope && Bun.isStandaloneExecutable && flag(argv, "--builder")) {
    console.error(
      "The manifest is built into this executable, so the builder cannot change it. Run the builder from the package's source: bun bin/serve.ts serve --builder",
    );
    return 2;
  }
  const o: ServeOptions = {
    all: flag(argv, "--all"),
    // A site package serves its tools to end users; the builder is for building it.
    builder: scope ? flag(argv, "--builder") : !flag(argv, "--no-builder"),
    debug: flag(argv, "--debug"),
    ...(scope ? { siteDir: scope.dir, name: scope.bin, sessionPrefix: "mcpa-pkg" } : {}),
  };
  const loginView = option(argv, "--login-view");
  if (loginView !== undefined) {
    if (loginView !== "window" && loginView !== "stream") {
      console.error("--login-view must be window or stream");
      return 2;
    }
    o.loginView = loginView;
  }
  if (!flag(argv, "--http")) {
    await serve(o);
    return -1;
  }
  const port = Number(option(argv, "--port") ?? DEFAULT_HTTP_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error("--port must be a port number");
    return 2;
  }
  const host = option(argv, "--host");
  const publicUrl = option(argv, "--public-url");
  const name = scope?.bin ?? "mcp-anything";
  let http: Awaited<ReturnType<typeof serveHttp>>;
  try {
    http = await serveHttp({
      ...o,
      port,
      noAuth: flag(argv, "--no-auth"),
      ...(host ? { host } : {}),
      ...(publicUrl ? { publicUrl } : {}),
    });
  } catch (e) {
    console.error(`Cannot serve over HTTP: ${(e as Error).message}`);
    return 1;
  }
  console.error(`${name} is serving MCP over HTTP at ${http.url}`);
  console.error(
    flag(argv, "--no-auth")
      ? "Authorization is OFF: any program on this machine can use your logged-in sessions."
      : "Clients sign in with OAuth: approve each one in the browser.",
  );
  console.error(`Claude Code: claude mcp add --transport http ${name} ${http.url}`);
  const shutdown = async () => {
    await http.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  return -1;
}

async function clientsCmd(argv: string[], scope?: SiteScope): Promise<number> {
  const name = scope?.bin ?? "mcp-anything";
  const p = pathsFor(defaultHome());
  await ensureHome(p);
  const store = new OAuthStore(join(p.home, "oauth", `${name}.json`));
  if (argv[0] === "revoke") {
    const id = argv[1];
    if (!id) {
      console.error(`Usage: ${name} clients revoke <client-id>|all`);
      return 2;
    }
    const n = await store.revokeClient(id);
    console.log(n ? `Revoked ${n} client(s) and their tokens.` : `No client ${id}.`);
    return n || id === "all" ? 0 : 1;
  }
  const list = await store.clients();
  if (!list.length) console.log(`No HTTP clients approved for ${name}.`);
  for (const c of list)
    console.log(
      `${c.client_id}  ${c.client_name ?? "(unnamed)"}  registered ${new Date(c.client_id_issued_at * 1000).toISOString().slice(0, 10)}  ${c.liveTokens} live token(s)`,
    );
  return 0;
}

async function doctor(scope?: SiteScope): Promise<number> {
  const p = pathsFor(defaultHome());
  await ensureHome(p);
  const checks = await runDoctor(
    p,
    process.env.MCPA_AGENT_BROWSER_BIN || "agent-browser",
    scope?.dir,
  );
  for (const c of checks)
    console.log(
      `${c.level === "ok" ? "ok  " : c.level === "warn" ? "warn" : "FAIL"} ${c.name.padEnd(13)} ${c.detail}`,
    );
  const failed = checks.filter((c) => c.level === "fail").length;
  console.log(failed ? `\n${failed} problem(s) found.` : "\nAll good.");
  return failed ? 1 : 0;
}

export async function main(argv: string[], scope?: SiteScope): Promise<number> {
  const [command, ...rest] = argv;
  if (!scope && command && /^https?:\/\//i.test(command)) return scaffoldCmd(command, rest);
  switch (command) {
    case "--version":
    case "-v":
      console.log(scope ? `${scope.version} (mcp-anything ${VERSION})` : VERSION);
      return 0;
    case undefined:
    case "--help":
    case "-h":
      console.log(scope ? siteUsage(scope) : USAGE);
      return 0;
    case "serve":
      return serveCmd(rest, scope);
    case "clients":
      return clientsCmd(rest, scope);
    case "install":
      return install(rest, scope);
    case "login":
      return siteCmd(rest, "login", scope);
    case "logout":
      return siteCmd(rest, "logout", scope);
    case "sites":
      return sites(scope);
    case "doctor":
      return doctor(scope);
    case "trust":
      if (scope) {
        console.error(`${scope.bin} needs no trust step: its manifest comes with the package.`);
        return 2;
      }
      return trust(rest);
    case "eval":
      return evalCmd(rest, scope);
    case "report":
      return reportCmd(rest, scope);
    default:
      console.error(`Unknown command: ${command}\n\n${scope ? siteUsage(scope) : USAGE}`);
      return 2;
  }
}

if (import.meta.main) {
  const code = await main(Bun.argv.slice(2));
  if (code >= 0) process.exit(code);
}
