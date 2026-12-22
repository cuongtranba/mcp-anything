import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type E2E, makeE2E, waitFor } from "./e2e-env.ts";
import { fixtureManifest, withPageCheck } from "./helpers.ts";
import { connect, consent, type Running, startHttp, typeLogin } from "./http-env.ts";

// Connecting an MCP client to a site package: allowing it includes logging in to the site.
const REPO_ROOT = new URL("..", import.meta.url).pathname;
let env: E2E;
let bin: string;
let running: Running | undefined;

async function serveSite(args: string[]): Promise<Running> {
  await running?.stop();
  running = await startHttp(env.paths.home, ["--all", ...args], bin);
  return running;
}

/** The address a login page sends the browser to once the login is over. */
async function leavesTo(s: Running, page: string, cookie = ""): Promise<string> {
  const location = await waitFor(async () => {
    const r = await fetch(page, { headers: { Cookie: cookie }, redirect: "manual" });
    return r.headers.get("location");
  });
  return new URL(location as string, s.base).href;
}

beforeAll(async () => {
  env = await makeE2E();
  const pkg = join(env.paths.home, "mcp-fixture");
  bin = join(pkg, "bin", "serve.ts");
  await mkdir(join(pkg, "bin"), { recursive: true });
  await Bun.write(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "mcp-fixture",
      version: "1.0.0",
      bin: { "mcp-fixture": "bin/serve.ts" },
    }),
  );
  await Bun.write(
    bin,
    `import { runSite } from "${REPO_ROOT}src/index.ts";\nawait runSite(new URL("..", import.meta.url));\n`,
  );
  const manifest = await fixtureManifest(env.fixture.origin);
  await Bun.write(
    join(pkg, "manifest.json"),
    JSON.stringify(withPageCheck(manifest, env.fixture.origin)),
  );
});
afterAll(async () => {
  await running?.stop();
  await env?.cleanup();
});

describe("connecting a client to a site package", () => {
  // Regression: the client got its access without a word about the site's login, and its first tool
  // call then failed with LOGIN_REQUIRED.
  test("the user logs in to the site before the client gets its access, and tools then work", async () => {
    const s = await serveSite(["--login-view", "stream"]);
    const { answer, exchange } = await consent(s, "read");
    const page = new URL(answer.headers.get("location") ?? "", s.base).href;
    expect(page).toStartWith(`${s.base}/login/`);
    const viewer = (answer.headers.get("set-cookie") ?? "").split(";")[0] as string;
    await typeLogin(s, page, viewer, "alice");

    const back = await fetch(await leavesTo(s, page, viewer), { redirect: "manual" });
    expect(back.status).toBe(302);
    const { access } = await exchange(back.headers.get("location") ?? "");
    const c = await connect(s, access, "modern");
    const r = await c.callTool({ name: "fixture_search_notes", arguments: { query: "bun" } });
    await c.close();
    expect(r.isError).toBeFalsy();
  });

  test("on the user's own computer, a client is allowed without a code and a working login is reused", async () => {
    const s = await serveSite([]);
    const { html, answer, exchange } = await consent(s, "read");
    expect(html).toContain("log in to Fixture Notes");
    expect(html).not.toContain('name="code"');
    const page = new URL(answer.headers.get("location") ?? "", s.base).href;
    const back = await fetch(await leavesTo(s, page), { redirect: "manual" });
    const { access } = await exchange(back.headers.get("location") ?? "");
    expect(access).not.toBe("");
  });
});
