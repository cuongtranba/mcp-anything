import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cli } from "./mcp-client.ts";

let home: string;
let mcpaHome: string;
/** Install writes client configs under HOME, so it runs with a temporary one. */
const install = (args: string[]) =>
  cli(mcpaHome, ["install", ...args], { HOME: home, APPDATA: join(home, "AppData", "Roaming") });
/**
 * Doctor keeps the real HOME: agent-browser puts its sockets under it and rejects socket paths
 * over 103 bytes, which a temporary HOME can exceed.
 */
const doctor = (extra: Record<string, string> = {}) => cli(mcpaHome, ["doctor"], extra);

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "mcpa-home-"));
  mcpaHome = join(home, ".mcp-anything");
});
afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});

const desktopConfig = () =>
  process.platform === "darwin"
    ? join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
    : process.platform === "win32"
      ? join(home, "AppData", "Roaming", "Claude", "claude_desktop_config.json")
      : join(home, ".config", "Claude", "claude_desktop_config.json");

describe("install", () => {
  for (const [client, path] of [
    ["cursor", () => join(home, ".cursor", "mcp.json")],
    ["claude-desktop", desktopConfig],
  ] as const) {
    test(`--client ${client} adds one entry, keeps the others, and is a no-op the second time`, async () => {
      const file = path();
      const other = { command: "other-server", args: ["--x"] };
      await mkdir(dirname(file), { recursive: true });
      await Bun.write(file, JSON.stringify({ mcpServers: { other }, theme: "dark" }));

      const first = await install(["--client", client]);
      expect(first.code).toBe(0);
      const cfg = (await Bun.file(file).json()) as {
        mcpServers: Record<string, unknown>;
        theme: string;
      };
      expect(cfg.theme).toBe("dark");
      expect(cfg.mcpServers).toEqual({
        other,
        "mcp-anything": { command: "bunx", args: ["@cuongtran001/mcp-anything", "serve"] },
      });
      const before = await Bun.file(file).text();
      const backups = (await readdir(dirname(file))).filter((f) => f.includes(".bak-"));
      expect(backups).toHaveLength(1);

      const second = await install(["--client", client]);
      expect(second.code).toBe(0);
      expect(second.out).toContain("already installed");
      expect(await Bun.file(file).text()).toBe(before);
      expect((await readdir(dirname(file))).filter((f) => f.includes(".bak-"))).toHaveLength(1);
    });
  }

  test("an unreadable config is left untouched", async () => {
    const file = join(home, ".cursor", "mcp.json");
    await Bun.write(file, "{ not json");
    const r = await install(["--client", "cursor"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("is not valid JSON");
    expect(await Bun.file(file).text()).toBe("{ not json");
  });
});

describe("doctor", () => {
  test("names a plaintext state file and exits non-zero", async () => {
    await mkdir(join(mcpaHome, "state"), { recursive: true });
    const plain = join(mcpaHome, "state", "reddit.json");
    await Bun.write(plain, "{}");
    const r = await doctor();
    expect(r.code).toBe(1);
    expect(r.out).toContain(`plaintext browser state ${plain}`);
    await rm(plain);
  });

  test("names an agent-browser that is too old and exits non-zero", async () => {
    const fake = join(home, "old-agent-browser");
    await Bun.write(fake, "#!/bin/sh\necho 'agent-browser 0.30.1'\n");
    await chmod(fake, 0o755);
    const r = await doctor({ MCPA_AGENT_BROWSER_BIN: fake });
    expect(r.code).toBe(1);
    expect(r.out).toContain("agent-browser 0.30.1 is older than 0.37.0");
  });

  test("passes on a working setup", async () => {
    const r = await doctor();
    expect(r.out).toContain("starts headless");
    expect(r.code).toBe(0);
  });
});
