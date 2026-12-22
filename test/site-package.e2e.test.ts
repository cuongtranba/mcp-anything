import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { PACKAGE_NAME } from "../src/index.ts";
import { TEST_KEY } from "./e2e-env.ts";
import { type Fixture, startFixture } from "./fixture-site/server.ts";
import { clone, fixtureManifest } from "./helpers.ts";
import { cli } from "./mcp-client.ts";

const REPO_ROOT = new URL("..", import.meta.url).pathname;
let root: string;
let home: string;
let pkg: string;
const clients: Client[] = [];
let fixture: Fixture | undefined;
/** A machine that has no agent-browser. */
const NO_AGENT_BROWSER = { MCPA_AGENT_BROWSER_BIN: "/nonexistent/agent-browser" };

/** The site package's own bin, the way `bunx mcp-example-com …` runs it. */
const source = () => ["bun", join(pkg, "bin", "serve.ts")];

async function pkgCli(
  args: string[],
  command = source(),
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn([...command, ...args], {
    env: { ...process.env, MCPA_HOME: home, MCPA_STATE_KEY: TEST_KEY, ...extraEnv },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const out = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
  return { code: await proc.exited, out };
}

async function pkgServer(
  args: string[],
  command = source(),
  extraEnv: Record<string, string> = {},
): Promise<Client> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  const client = new Client({ name: "mcpa-test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: command[0] as string,
      args: [...command.slice(1), "serve", ...args],
      env: { ...env, MCPA_HOME: home, MCPA_STATE_KEY: TEST_KEY, ...extraEnv },
      stderr: "pipe",
    }),
  );
  clients.push(client);
  return client;
}

const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name).sort();

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "mcpa-pkg-")));
  home = join(root, "home");
  pkg = join(root, "site");
});
afterAll(async () => {
  for (const c of clients) await c.close().catch(() => undefined);
  fixture?.stop();
  await rm(root, { recursive: true, force: true });
});

describe("mcp-anything <url>", () => {
  test("creates a site package named after the host, with the builder wired in", async () => {
    const r = await cli(home, [
      "https://www.example.com/",
      "--agent",
      "none",
      "--no-install",
      "--dir",
      pkg,
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Build an MCP server for https://www.example.com/");
    const p = (await Bun.file(join(pkg, "package.json")).json()) as {
      name: string;
      bin: Record<string, string>;
      dependencies: Record<string, string>;
    };
    expect(p.name).toBe("mcp-example-com");
    expect(p.bin).toEqual({ "mcp-example-com": "bin/serve.ts" });
    expect(Object.keys(p.dependencies)).toEqual([PACKAGE_NAME]);
    expect(await Bun.file(join(pkg, ".mcp.json")).json()).toEqual({
      mcpServers: {
        "mcp-example-com": { command: "bun", args: ["bin/serve.ts", "serve", "--builder"] },
      },
    });
    expect(await Bun.file(join(pkg, ".claude/skills/mcp-anything/SKILL.md")).exists()).toBe(true);
    expect(await Bun.file(join(pkg, "AGENTS.md")).text()).toContain("site id `example-com`");

    // Stand-in for `bun install`: the package's dependency resolves to this checkout.
    const dep = join(pkg, "node_modules", PACKAGE_NAME);
    await mkdir(dirname(dep), { recursive: true });
    await symlink(REPO_ROOT, dep);
  });

  test("the builder writes manifest.json into the site package, which then serves it", async () => {
    const c = await pkgServer(["--builder"]);
    const before = await names(c);
    expect(before).toContain("builder_write");
    expect(before.filter((n) => n.startsWith("example_com_"))).toEqual([]);

    const m = clone(await fixtureManifest()) as { site: { id: string } };
    m.site.id = "example-com";
    const w = (await c.callTool({ name: "builder_write", arguments: { manifest: m } }))
      .structuredContent as { written: boolean; path: string };
    expect(w).toMatchObject({ written: true, path: join(pkg, "manifest.json") });
    // Shipped with the package, so its tools are served without a trust step.
    expect((await names(c)).filter((n) => n.startsWith("example_com_"))).toContain(
      "example_com_search_notes",
    );
  });

  test("a site package serves only its own site, without the builder unless asked", async () => {
    const other = clone(await fixtureManifest()) as { site: { id: string } };
    other.site.id = "other";
    await mkdir(join(home, "sites", "other"), { recursive: true });
    await Bun.write(join(home, "sites", "other", "manifest.json"), JSON.stringify(other));
    expect((await cli(home, ["trust", "other", "--yes"])).code).toBe(0);

    const tools = await names(await pkgServer([]));
    expect(tools.filter((n) => n.startsWith("example_com_")).length).toBeGreaterThan(0);
    expect(tools.filter((n) => n.startsWith("other_") || n.startsWith("builder_"))).toEqual([]);
  });

  test("install adds the site package as its own MCP server", async () => {
    const r = await pkgCli(["install", "--client", "print"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      JSON.stringify(
        {
          mcpServers: {
            "mcp-example-com": { command: "bunx", args: ["mcp-example-com", "serve"] },
          },
        },
        null,
        2,
      ),
    );
  });

  test("a compiled site package runs its tools and installs itself with no agent-browser, Bun project or folder", async () => {
    fixture = startFixture();
    const origin = fixture.otherOrigin;
    await Bun.write(
      join(pkg, "manifest.json"),
      JSON.stringify({
        manifestVersion: 1,
        site: {
          id: "example-com",
          name: "Status",
          version: "0.1.0",
          origins: [origin],
          startUrl: origin,
        },
        tools: [
          {
            name: "status",
            description: "Read the site's status",
            effect: "read",
            input: { type: "object" },
            output: { type: "object", required: ["status"] },
            strategies: [
              { kind: "request", request: { method: "GET", url: `${origin}/v1/status` } },
            ],
          },
        ],
      }),
    );
    const build = Bun.spawn(["bun", "run", "compile"], {
      cwd: pkg,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(build.stdout).text(),
      new Response(build.stderr).text(),
    ]);
    expect(await build.exited, out + err).toBe(0);
    const exe = join(root, "mcp-example-com");
    await rename(join(pkg, "dist", "mcp-example-com"), exe);
    await rm(pkg, { recursive: true });

    const c = await pkgServer([], [exe], NO_AGENT_BROWSER);
    const called = await c.callTool({ name: "example_com_status", arguments: {} });
    expect(called.structuredContent).toEqual({ status: "ok" });
    const doctor = await pkgCli(["doctor"], [exe], NO_AGENT_BROWSER);
    expect(doctor.code, doctor.out).toBe(0);
    // The client must start the executable: bunx would need Bun and a published package.
    const r = await pkgCli(["install", "--client", "print"], [exe]);
    expect(r.out).toContain(
      JSON.stringify(
        { mcpServers: { "mcp-example-com": { command: exe, args: ["serve"] } } },
        null,
        2,
      ),
    );
  });
});
