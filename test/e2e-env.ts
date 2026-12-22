import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentBrowser,
  ensureHome,
  Manifest,
  namespaceFor,
  type Paths,
  pathsFor,
  Sessions,
} from "../src/index.ts";
import { type Fixture, startFixture } from "./fixture-site/server.ts";
import { fixtureManifest } from "./helpers.ts";

export const TEST_KEY = "a".repeat(64);

export interface E2E {
  paths: Paths;
  browser: AgentBrowser;
  sessions: Sessions;
  fixture: Fixture;
  manifest: Manifest;
  namespace: string;
  /** Log in to the fixture the way a user would, in the login window. */
  login(user?: string, m?: Manifest): Promise<void>;
  cleanup(): Promise<void>;
}

/** Poll until fn returns truthy (no fixed sleeps). */
export async function waitFor<T>(fn: () => Promise<T>, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await Bun.sleep(100);
  }
}

export async function makeE2E(): Promise<E2E> {
  process.env.MCPA_STATE_KEY = TEST_KEY;
  const home = await mkdtemp(join(tmpdir(), "mcpa-test-"));
  const paths = pathsFor(home);
  await ensureHome(paths);
  const namespace = namespaceFor(home);
  const browser = new AgentBrowser({
    configPath: paths.agentBrowserConfig,
    key: TEST_KEY,
    namespace,
    cwd: home,
    idleTimeoutMs: 120_000,
  });
  const sessions = new Sessions(browser, paths);
  const fixture = startFixture();
  const manifest = Manifest.parse(await fixtureManifest(fixture.origin));
  const env: E2E = {
    paths,
    browser,
    sessions,
    fixture,
    manifest,
    namespace,
    async login(user = "alice", m = manifest) {
      const done = sessions.login(m, { headed: false, timeoutMs: 60_000, pollMs: 250 });
      // With a still-valid saved session (after a challenge), login finishes without the form.
      let finished = false;
      const settled = done.then(
        () => {
          finished = true;
        },
        () => {
          finished = true;
        },
      );
      const s = sessions.loginSession(manifest.site.id);
      let seen = "";
      await waitFor(async () => {
        if (finished) return true;
        seen = browser.hasLaunch(s) ? await browser.url(s) : "(login window not open)";
        return seen.includes("/login");
      }).catch((e: Error) => {
        throw new Error(`${e.message}: the login window showed ${seen}`);
      });
      if (!finished) {
        try {
          await browser.cmd(s, ["find", "label", "Username", "fill", user]);
          await browser.cmd(s, ["find", "label", "Password", "fill", "pw"]);
          await browser.cmd(s, ["find", "role", "button", "click", "--name", "Sign in"]);
        } catch (e) {
          await settled;
          if (!finished) throw e;
        }
      }
      await done;
    },
    async cleanup() {
      await sessions.shutdown();
      await browser.close(sessions.loginSession(manifest.site.id));
      fixture.stop();
      await rm(home, { recursive: true, force: true });
    },
  };
  return env;
}
