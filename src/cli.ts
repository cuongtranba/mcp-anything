#!/usr/bin/env bun
import { VERSION } from "./version.ts";

const USAGE = `mcp-anything ${VERSION}

Usage: mcp-anything <command> [options]

Commands:
  --version, -v   Print the version
  --help, -h      Show this help
`;

export async function main(argv: string[]): Promise<number> {
  const [command] = argv;
  if (command === "--version" || command === "-v") {
    console.log(VERSION);
    return 0;
  }
  if (!command || command === "--help" || command === "-h") {
    console.log(USAGE);
    return 0;
  }
  console.error(`Unknown command: ${command}\n\n${USAGE}`);
  return 2;
}

if (import.meta.main) {
  process.exit(await main(Bun.argv.slice(2)));
}
