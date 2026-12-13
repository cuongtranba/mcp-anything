import { copyFile, mkdir } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SKILL_PATH } from "./server/server.ts";
import { PACKAGE_NAME } from "./version.ts";

export const CLIENTS = ["claude-code", "claude-desktop", "cursor", "print"] as const;
export type ClientId = (typeof CLIENTS)[number];

export const SERVER_NAME = "mcp-anything";
export const SERVER_ENTRY = { command: "bunx", args: [PACKAGE_NAME, "serve"] };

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
export async function mergeConfig(path: string): Promise<InstallResult> {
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
  if (isDeepStrictEqual(servers[SERVER_NAME], SERVER_ENTRY))
    return { changed: false, message: `already installed in ${path}` };
  let backup = "";
  if (exists) {
    backup = `${path}.bak-${new Date().toISOString().replaceAll(":", "-")}`;
    await copyFile(path, backup);
  }
  const replaced = servers[SERVER_NAME] !== undefined;
  cfg.mcpServers = { ...servers, [SERVER_NAME]: SERVER_ENTRY };
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(cfg, null, 2)}\n`);
  return {
    changed: true,
    message: `${replaced ? "updated" : "added"} "${SERVER_NAME}" in ${path}${backup ? ` (backup: ${backup})` : ""}`,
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
export async function installClaudeCode(): Promise<InstallResult> {
  if ((await run(["claude", "mcp", "get", SERVER_NAME])).code === 0)
    return { changed: false, message: `"${SERVER_NAME}" is already configured in Claude Code` };
  const r = await run([
    "claude",
    "mcp",
    "add",
    "--scope",
    "user",
    SERVER_NAME,
    "--",
    SERVER_ENTRY.command,
    ...SERVER_ENTRY.args,
  ]);
  if (r.code !== 0) throw new Error(`claude mcp add failed: ${r.out.slice(0, 300)}`);
  return { changed: true, message: `added "${SERVER_NAME}" to Claude Code (user scope)` };
}

/** Copy the builder skill where Claude Code finds personal skills. */
export async function installSkill(home = homedir()): Promise<InstallResult> {
  const dest = join(home, ".claude", "skills", SERVER_NAME, "SKILL.md");
  const src = await Bun.file(SKILL_PATH).text();
  const cur = Bun.file(dest);
  if ((await cur.exists()) && (await cur.text()) === src)
    return { changed: false, message: `skill already at ${dest}` };
  await mkdir(dirname(dest), { recursive: true });
  await Bun.write(dest, src);
  return { changed: true, message: `copied the builder skill to ${dest}` };
}

export function printConfig(): string {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: SERVER_ENTRY } }, null, 2);
}
