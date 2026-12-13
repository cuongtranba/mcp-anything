/**
 * Release smoke test: pack the package the way npm would publish it, run it with bunx from the
 * tarball, and check that `serve` answers tools/list. Catches a missing file in package.json
 * "files", a broken bin or a dependency that only resolves inside the repo.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = await mkdtemp(join(tmpdir(), "mcpa-pack-"));
try {
  const pack = Bun.spawnSync(["bun", "pm", "pack", "--destination", dir, "--quiet"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (pack.exitCode !== 0) throw new Error(`bun pm pack failed: ${pack.stderr.toString()}`);
  const tarball = join(dir, (await readdir(dir)).find((f) => f.endsWith(".tgz")) ?? "");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  const client = new Client({ name: "mcpa-smoke", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: "bunx",
      args: ["-p", tarball, "mcp-anything", "serve"],
      cwd: dir,
      env: { ...env, MCPA_HOME: join(dir, "home"), MCPA_STATE_KEY: "a".repeat(64) },
      stderr: "inherit",
    }),
  );
  const names = (await client.listTools()).tools.map((t) => t.name);
  await client.close();
  for (const want of [
    "mcpa_sites",
    "mcpa_eval",
    "mcpa_report",
    "builder_probe_start",
    "builder_eval",
  ])
    if (!names.includes(want))
      throw new Error(`tools/list is missing ${want}: ${names.join(", ")}`);
  console.log(`ok: ${tarball.split("/").pop()} serves ${names.length} tools`);

  // The template must survive packing, dot files included.
  const site = join(dir, "site");
  const scaffold = Bun.spawnSync(
    [
      "bunx",
      "-p",
      tarball,
      "mcp-anything",
      "https://www.example.com/",
      "--agent",
      "none",
      "--no-install",
      "--dir",
      site,
    ],
    { cwd: dir, env: { ...env, MCPA_HOME: join(dir, "home") }, stdout: "pipe", stderr: "pipe" },
  );
  if (scaffold.exitCode !== 0)
    throw new Error(
      `scaffolding failed: ${scaffold.stdout.toString()}${scaffold.stderr.toString()}`,
    );
  for (const f of [
    "package.json",
    "bin/serve.ts",
    "AGENTS.md",
    ".mcp.json",
    ".gitignore",
    ".github/workflows/ci.yml",
    ".claude/skills/mcp-anything/SKILL.md",
    "test/manifest.test.ts",
  ])
    if (!(await Bun.file(join(site, f)).exists())) throw new Error(`the scaffold is missing ${f}`);
  console.log("ok: the packed template scaffolds a site package");
} finally {
  await rm(dir, { recursive: true, force: true });
}
