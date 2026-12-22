import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChromeBrowser, Executor, Sessions } from "../src/index.ts";
import { type E2E, makeE2E, TEST_KEY, waitFor } from "./e2e-env.ts";
import { cli } from "./mcp-client.ts";

let env: E2E;
let b: ChromeBrowser;
let s: string;

beforeAll(async () => {
  env = await makeE2E();
  await env.login();
  b = env.browser;
  s = await env.sessions.ensure(env.manifest);
});
afterAll(async () => {
  await env?.cleanup();
});

describe("what the tools' browser does on a page", () => {
  test("UI steps go on in a tab that a click opened", async () => {
    // Bug: steps stay on the old tab, so a site that opens results in a new tab reads nothing.
    const m = structuredClone(env.manifest);
    m.tools.push({
      ...structuredClone(m.tools.find((t) => t.name === "search_notes")),
      name: "popup_search",
      strategies: [
        {
          kind: "ui",
          steps: [
            { open: `${env.fixture.origin}/popup` },
            { fill: { target: { placeholder: "Find in new tab" }, value: "{{query}}" } },
            { click: { role: "button", name: "Find", exact: true } },
            { wait: { target: { css: "ul.results" } } },
            {
              extract: {
                js: "return { items: [...document.querySelectorAll('.note')].map((n) => ({ id: n.dataset.id, title: n.querySelector('.title').textContent, body: n.querySelector('.body').textContent })) };",
              },
            },
          ],
        },
      ],
    } as (typeof m.tools)[number]);
    const r = await new Executor(env.sessions).call(m, "popup_search", { query: "pasta" });
    expect((r.output as { items: { title: string }[] }).items.map((i) => i.title)).toEqual([
      "Cooking pasta",
    ]);
  });

  test("a click on a covered element fails and does not reach what covers it", async () => {
    // Bug: the click lands on the overlay (a banner's Accept, a dialog's Delete) and reports success.
    await b.cmd(s, ["open", `${env.fixture.origin}/dialog`]);
    await b.evaluate(
      s,
      `document.body.insertAdjacentHTML("beforeend", '<div id="banner" style="position:fixed;inset:0;z-index:9" onclick="document.body.dataset.banner=1"></div>')`,
    );
    await expect(b.cmd(s, ["click", "#far"])).rejects.toThrow("covered by <div#banner>");
    expect(await b.evaluate(s, "({ ...document.body.dataset })")).toEqual({});
  });

  test("a confirm dialog is answered with Cancel and the page goes on", async () => {
    // Bug: the page hangs on the open dialog, or the driver agrees to a deletion nobody confirmed.
    await b.cmd(s, ["open", `${env.fixture.origin}/dialog`]);
    await b.evaluate(
      s,
      "void (document.querySelector('#far').onclick = () => { document.body.dataset.said = String(confirm('Delete?')); })",
    );
    await b.cmd(s, ["click", "#far"]);
    expect(await b.evaluate(s, "document.body.dataset.said")).toBe("false");
  });
});

describe("the life of a browser", () => {
  test("a saved login keeps the localStorage of every origin the session visited", async () => {
    // Bug: a site that keeps its token in localStorage, or on a separate login origin, is logged
    // out after every restart.
    const one = new ChromeBrowser({ key: TEST_KEY });
    const origins = [env.fixture.otherOrigin, env.fixture.origin];
    const file = join(env.paths.state, "storage.json");
    try {
      for (const o of origins) {
        await one.cmd("a", ["open", `${o}/login`]);
        await one.evaluate("a", `localStorage.setItem("token", "for " + location.port)`);
      }
      await one.cmd("a", ["state", "save", file]);
      one.setLaunch("b", { state: `${file}.enc` });
      for (const o of origins) {
        await one.cmd("b", ["open", `${o}/login`]);
        expect(await one.evaluate("b", `localStorage.getItem("token")`)).toBe(
          `for ${new URL(o).port}`,
        );
      }
    } finally {
      await one.close("a");
      await one.close("b");
    }
  });

  test("an unused browser closes, and the next call starts it again logged in", async () => {
    // Bug: every site ever called keeps a Chrome in memory, or an idle one comes back logged out.
    const quick = new ChromeBrowser({ key: TEST_KEY, idleTimeoutMs: 20 });
    const sessions = new Sessions(quick, env.paths, "mcpa-idle");
    try {
      const idle = await sessions.ensure(env.manifest);
      await waitFor(async () => !quick.running(idle));
      const r = await new Executor(sessions).call(env.manifest, "search_notes", { query: "pasta" });
      expect(r.strategy).toBe("request");
    } finally {
      await quick.close(sessions.runtimeSession(env.manifest.site.id));
    }
  });

  test("a killed server leaves no Chrome running and no profile with the login behind", async () => {
    // Bug: a crash or kill -9 strands a logged-in Chrome, or its profile with live cookies on disk.
    const src = new URL("../src/index.ts", import.meta.url).pathname;
    const server = Bun.spawn(
      [
        "bun",
        "-e",
        `const { ChromeBrowser } = await import(${JSON.stringify(src)});
         await new ChromeBrowser({ key: "${TEST_KEY}" }).cmd("k", ["open", "about:blank"]);
         console.log("up"); await new Promise(() => setInterval(() => {}, 1000));`,
      ],
      { stdout: "pipe", stderr: "inherit" },
    );
    await server.stdout.getReader().read();
    const mine = `mcpa-chrome-${server.pid}-`;
    const profiles = async () => (await readdir(tmpdir())).filter((f) => f.startsWith(mine));
    expect(await profiles()).toHaveLength(1);
    server.kill("SIGKILL");
    await server.exited;
    await waitFor(async () => Bun.spawnSync(["pgrep", "-f", mine]).exitCode === 1);
    // The next mcp-anything process that starts a browser removes it.
    await cli(env.paths.home, ["doctor"]);
    expect(await profiles()).toEqual([]);
  });
});
