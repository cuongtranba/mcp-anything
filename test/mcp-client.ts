import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { TEST_KEY } from "./e2e-env.ts";

export const CLI = new URL("../src/cli.ts", import.meta.url).pathname;

/** Start `mcp-anything serve` as a real subprocess and connect an MCP client to it over stdio. */
export async function connect(
  home: string,
  args: string[] = [],
  extraEnv: Record<string, string> = {},
): Promise<Client> {
  const client = new Client({ name: "mcpa-test", version: "0.0.0" });
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  await client.connect(
    new StdioClientTransport({
      command: "bun",
      args: [CLI, "serve", ...args],
      env: { ...env, MCPA_HOME: home, MCPA_STATE_KEY: TEST_KEY, ...extraEnv },
      stderr: "pipe",
    }),
  );
  return client;
}

/** Run the CLI as a subprocess. */
export async function cli(
  home: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(["bun", CLI, ...args], {
    env: { ...process.env, MCPA_HOME: home, MCPA_STATE_KEY: TEST_KEY, ...extraEnv },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const out = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
  return { code: await proc.exited, out };
}
