import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Executor, type McpaError } from "../src/index.ts";
import { type E2E, makeE2E } from "./e2e-env.ts";

let env: E2E;
let exec: Executor;
const call = (tool: string, input: unknown) => exec.call(env.manifest, tool, input);
const failure = (p: Promise<unknown>) => p.then(() => undefined).catch((e: McpaError) => e);
const control = (flags: Record<string, boolean>) =>
  fetch(`${env.fixture.origin}/__control`, { method: "POST", body: JSON.stringify(flags) });

beforeAll(async () => {
  env = await makeE2E();
  await env.login();
  exec = new Executor(env.sessions, { requestTimeoutMs: 3000, stepTimeoutMs: 8000 });
});
afterAll(async () => {
  await env?.cleanup();
});

describe("tool execution against the fixture site", () => {
  test("a read replays the site's own JSON request", async () => {
    const r = await call("search_notes", { query: "bun" });
    expect(r.strategy).toBe("request");
    expect(r.failures).toEqual([]);
    expect((r.output as { items: { title: string }[] }).items.map((i) => i.title)).toEqual([
      "Bun is fast",
      "Bun test runner",
    ]);
  });

  test("a GraphQL read returns the selected object", async () => {
    const r = await call("get_note", { id: "n1" });
    expect(r.output).toEqual({ id: "n1", title: "Bun is fast", body: "A JavaScript runtime" });
  });

  test("a CSRF-protected write succeeds with the token read from the page", async () => {
    const r = await call("create_note", { title: "hello csrf" });
    expect(r.strategy).toBe("request");
    expect(env.fixture.writes.map((w) => w.title)).toContain("hello csrf");
  });

  test("a signed request cannot be replayed, so the UI answers", async () => {
    const r = await call("signed_search", { query: "bun" });
    expect(r.strategy).toBe("ui");
    expect(r.failures).toEqual([expect.objectContaining({ kind: "request", status: 403 })]);
    expect((r.output as { items: unknown[] }).items.length).toBe(2);
  });

  test("when the API changes shape, a read falls back to the UI", async () => {
    env.fixture.flags.drift = true;
    try {
      const r = await call("search_notes", { query: "pasta" });
      expect(r.strategy).toBe("ui");
      expect(r.failures[0]?.errorClass).toBe("SELECT_MISMATCH");
      expect((r.output as { items: { title: string }[] }).items[0]?.title).toBe("Cooking pasta");
    } finally {
      env.fixture.flags.drift = false;
    }
  });

  test("a UI type step reaches a field found by its label", async () => {
    // Regression: `type` with a non-CSS locator sent `find … type`, which agent-browser rejects.
    const m = structuredClone(env.manifest);
    const tool = m.tools.find((t) => t.name === "create_note");
    const ui = tool?.strategies.find((s) => s.kind === "ui");
    if (!tool || ui?.kind !== "ui") throw new Error("fixture create_note has no UI strategy");
    ui.steps = ui.steps.map((s) =>
      "fill" in s && "label" in s.fill.target && s.fill.target.label === "Title"
        ? { type: s.fill }
        : s,
    );
    tool.strategies = [ui];
    const r = await exec.call(m, "create_note", { title: "typed title" });
    expect(r.strategy).toBe("ui");
    expect(env.fixture.writes.map((w) => w.title)).toContain("typed title");
  });

  test("a UI click reaches a button cut off by the bottom of the viewport", async () => {
    // Regression: agent-browser reported a CSS click on a button that straddled the viewport edge
    // as done while the click landed outside the page, so Facebook's Post button never fired.
    const m = structuredClone(env.manifest);
    const origin = m.site.origins[0];
    m.tools.push({
      name: "press_far_button",
      description: "Press the button at the bottom of the fixture dialog.",
      effect: "read",
      idempotent: true,
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: { clicked: { type: "boolean" } },
        required: ["clicked"],
      },
      strategies: [
        {
          kind: "ui",
          steps: [
            { open: `${origin}/dialog` },
            { click: { css: "#far" } },
            { extract: { js: "return { clicked: document.body.dataset.clicked === 'yes' };" } },
          ],
        },
      ],
      evals: [],
    } as unknown as (typeof m.tools)[number]);
    const r = await exec.call(m, "press_far_button", {});
    expect(r.output).toEqual({ clicked: true });
  });

  test("an HTTP 429 from the site stops the call instead of falling back to the UI", async () => {
    env.fixture.flags.throttleApi = true;
    try {
      const err = await failure(call("search_notes", { query: "bun" }));
      expect(err?.errorClass).toBe("RATE_LIMITED");
    } finally {
      env.fixture.flags.throttleApi = false;
    }
  });

  test("a page refused with an empty HTTP error stops the call as rate limited", async () => {
    const m = structuredClone(env.manifest);
    const tool = m.tools.find((t) => t.name === "search_notes");
    if (!tool) throw new Error("fixture has no search_notes");
    tool.strategies = tool.strategies.filter((s) => s.kind === "ui");
    env.fixture.flags.throttlePages = true;
    try {
      const err = await failure(exec.call(m, "search_notes", { query: "bun" }));
      expect(err?.errorClass).toBe("RATE_LIMITED");
    } finally {
      env.fixture.flags.throttlePages = false;
    }
  });

  test("invalid input is rejected before anything is sent", async () => {
    const before = env.fixture.writes.length;
    const err = await failure(call("create_note", { body: "no title" }));
    expect(err?.errorClass).toBe("INPUT_INVALID");
    expect(env.fixture.writes.length).toBe(before);
  });

  test("a write that times out after sending returns OUTCOME_UNKNOWN and is not retried", async () => {
    env.fixture.flags.hangWrites = true;
    const before = env.fixture.writes.length;
    try {
      const err = await failure(call("create_note", { title: "maybe" }));
      expect(err?.errorClass).toBe("OUTCOME_UNKNOWN");
      expect(env.fixture.writes.length).toBe(before + 1);
    } finally {
      env.fixture.flags.hangWrites = false;
    }
  });

  test("an expired session stops calls until the user logs in again", async () => {
    await control({ expire: true });
    expect((await failure(call("search_notes", { query: "bun" })))?.errorClass).toBe(
      "SESSION_EXPIRED",
    );
    expect((await failure(call("get_note", { id: "n1" })))?.errorClass).toBe("SESSION_EXPIRED");
    await env.login();
    exec.resetSite("fixture");
    expect((await call("get_note", { id: "n1" })).strategy).toBe("request");
  });

  test("a challenge pauses every call to the site until it is solved", async () => {
    env.fixture.flags.challenge = true;
    expect((await failure(call("get_note", { id: "n1" })))?.errorClass).toBe("CHALLENGE_REQUIRED");
    env.fixture.flags.challenge = false;
    expect((await failure(call("search_notes", { query: "bun" })))?.errorClass).toBe(
      "CHALLENGE_REQUIRED",
    );
    await env.login();
    exec.resetSite("fixture");
    expect((await call("search_notes", { query: "bun" })).strategy).toBe("request");
  });
});
