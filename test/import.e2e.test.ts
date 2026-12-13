import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { AgentBrowser } from "../src/index.ts";
import { type E2E, makeE2E, TEST_KEY } from "./e2e-env.ts";
import { fixtureManifest } from "./helpers.ts";
import { cli, connect } from "./mcp-client.ts";

let env: E2E;
/** The user's everyday browser, already signed in to the fixture site. */
let source: AgentBrowser;

const cdpUrlOf = async (session: string) =>
  (await source.cmd<{ cdpUrl: string }>(session, ["get", "cdp-url"])).cdpUrl;

beforeAll(async () => {
  env = await makeE2E();
  const dir = join(env.paths.sites, "fixture");
  await mkdir(dir, { recursive: true });
  await Bun.write(
    join(dir, "manifest.json"),
    JSON.stringify(await fixtureManifest(env.fixture.origin)),
  );
  expect((await cli(env.paths.home, ["trust", "fixture", "--yes"])).code).toBe(0);
  source = new AgentBrowser({
    configPath: env.paths.agentBrowserConfig,
    key: TEST_KEY,
    namespace: "mcpa-src",
    cwd: env.paths.home,
  });
  await source.cmd("in", ["open", `${env.fixture.origin}/login`]);
  await source.cmd("in", ["find", "label", "Username", "fill", "alice"]);
  await source.cmd("in", ["find", "label", "Password", "fill", "pw"]);
  await source.cmd("in", ["find", "role", "button", "click", "--name", "Sign in"]);
  await source.cmd("in", [
    "cookies",
    "set",
    "other",
    "unrelated",
    "--domain",
    "example.org",
    "--path",
    "/",
  ]);
  await source.cmd("out", ["open", `${env.fixture.origin}/login`]);
});
afterAll(async () => {
  await source?.close("in");
  await source?.close("out");
  await env?.cleanup();
});

describe("login imported from a signed-in browser", () => {
  test("the site's cookies become its encrypted session and tools work", async () => {
    const r = await cli(env.paths.home, [
      "login",
      "fixture",
      "--from",
      await cdpUrlOf("in"),
      "--yes",
    ]);
    expect(r.out).toContain("Logged in as alice");
    expect(r.code).toBe(0);
    expect(await Bun.file(env.sessions.encryptedStateFile("fixture")).exists()).toBe(true);

    const c = await connect(env.paths.home, ["--all"]);
    const res = await c.callTool({ name: "fixture_search_notes", arguments: { query: "bun" } });
    expect((res.structuredContent as { items: unknown[] }).items).toHaveLength(2);
    await c.close();
  });

  test("cookies of other sites are not imported", async () => {
    const s = await env.sessions.ensure(env.manifest);
    const { cookies } = await env.browser.cmd<{ cookies: { name: string; domain: string }[] }>(s, [
      "cookies",
    ]);
    expect(cookies.map((x) => x.name)).toContain("sid");
    expect(cookies.some((x) => x.domain.includes("example.org"))).toBe(false);
  });

  test("a browser that is not signed in to the site is refused", async () => {
    const r = await cli(env.paths.home, [
      "login",
      "fixture",
      "--from",
      await cdpUrlOf("out"),
      "--yes",
    ]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/LOGIN_REQUIRED: .*(not logged in|no cookies)/);
  });
});
