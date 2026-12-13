import { mkdir, readdir } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { SKILL_PATH } from "./server/server.ts";
import { PACKAGE_NAME, VERSION } from "./version.ts";

export const TEMPLATE_DIR = new URL("../template", import.meta.url).pathname;

export type AgentId = "claude" | "codex" | "none";

export interface ScaffoldOptions {
  url: string;
  /** Site id; derived from the URL's host when omitted. */
  id?: string;
  /** npm package name (default mcp-<id>). */
  name?: string;
  /** Target directory (default ./mcp-<id>). */
  dir?: string;
}

export interface Scaffolded {
  dir: string;
  id: string;
  packageName: string;
  bin: string;
  url: string;
}

/** "https://www.web.com/x" → "web-com". */
export function siteIdFromUrl(url: URL): string {
  return url.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Create a site package from the template: package.json with a bin that serves the site, agent
 * instructions, the builder skill, project MCP config wired to the builder, a manifest test and CI.
 * The manifest itself is written later by builder_write.
 */
export async function scaffold(o: ScaffoldOptions): Promise<Scaffolded> {
  let url: URL;
  try {
    url = new URL(o.url);
  } catch {
    throw new Error(`not a URL: ${o.url}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error(`only http(s) sites can be wrapped: ${o.url}`);
  const id = o.id ?? siteIdFromUrl(url);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id))
    throw new Error(
      `"${id}" is not a valid site id (lowercase letters, digits and dashes); pass --id`,
    );
  const packageName = o.name ?? `mcp-${id}`;
  const bin = basename(packageName);
  const dir = resolve(o.dir ?? `mcp-${id}`);
  const existing = await readdir(dir).catch(() => [] as string[]);
  if (existing.length) throw new Error(`${dir} already exists and is not empty`);

  const vars: Record<string, string> = {
    id,
    url: url.href,
    host: url.hostname.replace(/^www\./, ""),
    package: packageName,
    bin,
    corePackage: PACKAGE_NAME,
    coreVersion: VERSION,
  };
  for (const src of await templateFiles(TEMPLATE_DIR)) {
    // Dot files are stored as _name in the template, since npm drops some dot files from packages.
    const rel = relative(TEMPLATE_DIR, src)
      .split("/")
      .map((p) => p.replace(/^_/, "."))
      .join("/");
    const text = (await Bun.file(src).text()).replace(/%%(\w+)%%/g, (m, k: string) => vars[k] ?? m);
    const dest = join(dir, rel);
    await mkdir(dirname(dest), { recursive: true });
    await Bun.write(dest, text);
  }
  const skill = join(dir, ".claude", "skills", "mcp-anything", "SKILL.md");
  await mkdir(dirname(skill), { recursive: true });
  await Bun.write(skill, await Bun.file(SKILL_PATH).text());
  return { dir, id, packageName, bin, url: url.href };
}

async function templateFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await templateFiles(p)));
    else out.push(p);
  }
  return out.sort();
}

/** The first message the agent gets in a new site package. */
export function buildPrompt(s: Scaffolded, goals?: string): string {
  return [
    `Build an MCP server for ${s.url} with mcp-anything.`,
    `This folder is the site package ${s.packageName} for site id "${s.id}".`,
    "Read AGENTS.md first, then follow the mcp-anything skill (.claude/skills/mcp-anything/SKILL.md) with the builder tools of the",
    `"${s.bin}" MCP server.`,
    goals
      ? `The tools should: ${goals}.`
      : "Start by asking me which tools I want (what I want to read and what I want to do on the site).",
  ].join(" ");
}

/** The agent command, with the site package's builder server wired in for the session. */
export function agentCommand(
  agent: Exclude<AgentId, "none">,
  s: Scaffolded,
  prompt: string,
): string[] {
  if (agent === "claude") return ["claude", prompt]; // reads the project's .mcp.json
  const key = `mcp_servers.${s.bin}`;
  return [
    "codex",
    "-c",
    `${key}.command="bun"`,
    "-c",
    `${key}.args=${JSON.stringify([join(s.dir, "bin", "serve.ts"), "serve", "--builder"])}`,
    prompt,
  ];
}

function option(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function run(cmd: string[], cwd: string): Promise<number> {
  try {
    return await Bun.spawn(cmd, { cwd, stdio: ["inherit", "inherit", "inherit"] }).exited;
  } catch {
    return 127;
  }
}

/** `mcp-anything <url>`: scaffold the site package, install it, and open the agent in it. */
export async function scaffoldCmd(url: string, argv: string[]): Promise<number> {
  const agentOpt = option(argv, "--agent");
  if (agentOpt && !["claude", "codex", "none"].includes(agentOpt)) {
    console.error("--agent is claude, codex or none");
    return 2;
  }
  let s: Scaffolded;
  try {
    s = await scaffold({
      url,
      ...(option(argv, "--id") ? { id: option(argv, "--id") } : {}),
      ...(option(argv, "--name") ? { name: option(argv, "--name") } : {}),
      ...(option(argv, "--dir") ? { dir: option(argv, "--dir") } : {}),
    });
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
  console.log(`Created ${s.packageName} for ${s.url} in ${s.dir}`);
  if (Bun.which("git")) await run(["git", "init", "-q"], s.dir);
  if (!argv.includes("--no-install") && (await run(["bun", "install"], s.dir)) !== 0)
    console.error(`bun install failed in ${s.dir}; run it there before starting the agent.`);

  const agent: AgentId =
    (agentOpt as AgentId | undefined) ??
    (!process.stdin.isTTY
      ? "none"
      : Bun.which("claude")
        ? "claude"
        : Bun.which("codex")
          ? "codex"
          : "none");
  const prompt = buildPrompt(s, option(argv, "--goals"));
  if (agent === "none") {
    console.log(
      [
        "",
        "Next: open your agent in that folder and give it this task:",
        "",
        `  ${prompt}`,
        "",
        `Claude Code picks up the builder from .mcp.json; for another client, run "bun bin/serve.ts serve --builder" as its MCP server.`,
      ].join("\n"),
    );
    return 0;
  }
  console.log(`Starting ${agent} in ${s.dir}…`);
  return run(agentCommand(agent, s, prompt), s.dir);
}
