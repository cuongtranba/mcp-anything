#!/usr/bin/env bun
import { ManifestStore } from "./manifest/store.ts";
import { defaultHome, ensureHome, pathsFor } from "./paths.ts";
import { serve } from "./server/server.ts";
import { VERSION } from "./version.ts";

const USAGE = `mcp-anything ${VERSION}

Usage: mcp-anything <command> [options]

Commands:
  serve [--all] [--no-builder]   Run the MCP server on stdio
  trust <site> [--yes]           Review a user manifest's scripts and origins, then trust it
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
    default:
      console.error(`Unknown command: ${command}\n\n${USAGE}`);
      return 2;
  }
}

if (import.meta.main) {
  const code = await main(Bun.argv.slice(2));
  if (code >= 0) process.exit(code);
}
