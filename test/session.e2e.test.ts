import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFile, stat } from "node:fs/promises";
import { McpaError } from "../src/index.ts";
import { type E2E, makeE2E } from "./e2e-env.ts";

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
});
