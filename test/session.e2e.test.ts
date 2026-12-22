import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFile, stat } from "node:fs/promises";
import { McpaError, Sessions } from "../src/index.ts";
import { type E2E, makeE2E } from "./e2e-env.ts";
import { withPageCheck } from "./helpers.ts";

let env: E2E;
beforeAll(async () => {
  env = await makeE2E();
});
afterAll(async () => {
  await env?.cleanup();
});

describe("headless user agent", () => {
  // Regression: a site with no login ran with Chrome's "HeadlessChrome" user agent, which
  // Cloudflare-fronted sites answer with 403 on every call.
  test("a site without login presents a Chrome user agent, not HeadlessChrome", async () => {
    const { auth: _auth, ...rest } = env.manifest;
    const open = { ...rest, site: { ...env.manifest.site, id: "fixture-open" } };
    const s = await env.sessions.ensure(open);
    const ua = await env.browser.evaluate<string>(s, "navigator.userAgent");
    expect(ua).toContain("Chrome/");
    expect(ua).not.toContain("HeadlessChrome");
    await env.browser.close(s);
  });
});

describe("login and encrypted state", () => {
  test("a tool call before login fails with LOGIN_REQUIRED", async () => {
    const err = await env.sessions.ensure(env.manifest).catch((e) => e);
    expect(err).toBeInstanceOf(McpaError);
    expect((err as McpaError).errorClass).toBe("LOGIN_REQUIRED");
  });

  test("login saves only an encrypted state file, with no cookie value in it", async () => {
    await env.login("alice");
    const profile = await env.sessions.profile("fixture");
    expect(profile.account).toEqual({ username: "alice" });
    expect(profile.status).toBe("active");
    expect(profile.userAgent).not.toContain("HeadlessChrome");

    expect(await Bun.file(env.sessions.stateFile("fixture")).exists()).toBe(false);
    const enc = env.sessions.encryptedStateFile("fixture");
    expect((await stat(enc)).mode & 0o777).toBe(0o600);
    const raw = await readFile(enc);
    expect(() => JSON.parse(raw.toString("utf8"))).toThrow();
    const sids = env.fixture.sessionIds();
    expect(sids.length).toBeGreaterThan(0);
    for (const sid of sids) expect(raw.includes(Buffer.from(sid))).toBe(false);
  });

  test("a fresh headless session loaded from the saved state is logged in", async () => {
    const s = await env.sessions.ensure(env.manifest);
    await env.browser.cmd(s, ["open", `${env.fixture.origin}/`]);
    expect(await env.browser.url(s)).toBe(`${env.fixture.origin}/`);
    const ua = await env.browser.evaluate<string>(s, "navigator.userAgent");
    expect(ua).not.toContain("HeadlessChrome");
  });

  // Regression: stopping the server after agent-browser had closed the idle browser saved the blank
  // browser that replaced it, so every restart logged the user out of the site.
  test("a saved login survives a server that stops after its idle browser closed", async () => {
    const s = await env.sessions.ensure(env.manifest);
    await env.browser.cmd(s, ["close"]);
    await env.sessions.shutdown();

    const next = new Sessions(env.browser, env.paths);
    const again = await next.ensure(env.manifest);
    await env.browser.cmd(again, ["open", `${env.fixture.origin}/`]);
    expect(await env.browser.url(again)).toBe(`${env.fixture.origin}/`);
    await next.shutdown();
  });

  // Regression: a check that opens a page ran in the login window itself every 2 seconds, so the
  // username and password disappeared while the user was typing them.
  test("a user can fill in the login form while a check that opens a page is waiting", async () => {
    await env.sessions.logout("fixture");
    await env.login("bob", withPageCheck(env.manifest, env.fixture.origin));
    expect((await env.sessions.profile("fixture")).account).toEqual({ session: "active" });
  });
});
