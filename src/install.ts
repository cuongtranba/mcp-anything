import { copyFile, mkdir } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SKILL_PATH } from "./server/server.ts";
import { PACKAGE_NAME } from "./version.ts";

export const CLIENTS = ["claude-code", "claude-desktop", "cursor", "print"] as const;
export type ClientId = (typeof CLIENTS)[number];

/** One MCP server entry: mcp-anything itself, or a site package such as mcp-reddit. */
export interface ServerEntry {
  name: string;
  command: string;
  args: string[];
}

export const CORE_ENTRY: ServerEntry = {
  name: "mcp-anything",
  command: "bunx",
  args: [PACKAGE_NAME, "serve"],
};

const configEntry = (e: ServerEntry) => ({ command: e.command, args: e.args });

export interface InstallResult {
  changed: boolean;
  message: string;
}

export function configPathFor(client: "claude-desktop" | "cursor", home = homedir()): string {
  if (client === "cursor") return join(home, ".cursor", "mcp.json");
  if (platform() === "darwin")
    return join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  if (platform() === "win32")
    return join(
      process.env.APPDATA ?? join(home, "AppData", "Roaming"),
      "Claude",
      "claude_desktop_config.json",
    );
  return join(home, ".config", "Claude", "claude_desktop_config.json");
}

/**
 * Add the server to a client's JSON config, keeping every other entry. An existing file is backed
 * up before it changes; an unreadable one is left alone.
 */
export async function mergeConfig(
  path: string,
  entry: ServerEntry = CORE_ENTRY,
): Promise<InstallResult> {
  const f = Bun.file(path);
  const exists = await f.exists();
  let cfg: Record<string, unknown> = {};
  if (exists) {
    const text = await f.text();
    try {
      cfg = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      throw new Error(
        `${path} is not valid JSON; fix it or add the entry by hand (install --client print)`,
      );
    }
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg))
      throw new Error(`${path} does not hold a JSON object; not changed`);
  }
  const servers = (cfg.mcpServers ?? {}) as Record<string, unknown>;
  if (typeof servers !== "object" || Array.isArray(servers))
    throw new Error(`${path}: "mcpServers" is not an object; not changed`);
  if (isDeepStrictEqual(servers[entry.name], configEntry(entry)))
    return { changed: false, message: `already installed in ${path}` };
  let backup = "";
  if (exists) {
    backup = `${path}.bak-${new Date().toISOString().replaceAll(":", "-")}`;
    await copyFile(path, backup);
  }
  const replaced = servers[entry.name] !== undefined;
  cfg.mcpServers = { ...servers, [entry.name]: configEntry(entry) };
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(cfg, null, 2)}\n`);
  return {
    changed: true,
    message: `${replaced ? "updated" : "added"} "${entry.name}" in ${path}${backup ? ` (backup: ${backup})` : ""}`,
  };
}

async function run(cmd: string[]): Promise<{ code: number; out: string }> {
  try {
    const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
    ]);
    return { code: await p.exited, out: (out + err).trim() };
  } catch (e) {
    return { code: 127, out: e instanceof Error ? e.message : String(e) };
  }
}

/** Claude Code keeps its own config; go through its CLI (user scope, so every project sees it). */
export async function installClaudeCode(entry: ServerEntry = CORE_ENTRY): Promise<InstallResult> {
  if ((await run(["claude", "mcp", "get", entry.name])).code === 0)
    return { changed: false, message: `"${entry.name}" is already configured in Claude Code` };
  const r = await run([
    "claude",
    "mcp",
    "add",
    "--scope",
    "user",
    entry.name,
    "--",
    entry.command,
    ...entry.args,
  ]);
  if (r.code !== 0) throw new Error(`claude mcp add failed: ${r.out.slice(0, 300)}`);
  return { changed: true, message: `added "${entry.name}" to Claude Code (user scope)` };
}

/** Copy the builder skill where Claude Code finds personal skills. */
export async function installSkill(home = homedir()): Promise<InstallResult> {
  const dest = join(home, ".claude", "skills", CORE_ENTRY.name, "SKILL.md");
  const src = await Bun.file(SKILL_PATH).text();
  const cur = Bun.file(dest);
  if ((await cur.exists()) && (await cur.text()) === src)
    return { changed: false, message: `skill already at ${dest}` };
  await mkdir(dirname(dest), { recursive: true });
  await Bun.write(dest, src);
  return { changed: true, message: `copied the builder skill to ${dest}` };
}

export function printConfig(entry: ServerEntry = CORE_ENTRY): string {
  return JSON.stringify({ mcpServers: { [entry.name]: configEntry(entry) } }, null, 2);
}
