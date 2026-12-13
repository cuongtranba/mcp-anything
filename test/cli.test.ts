import { expect, test } from "bun:test";
import { VERSION } from "../src/index.ts";

const CLI = new URL("../src/cli.ts", import.meta.url).pathname;

test("--version prints the package version", async () => {
  const proc = Bun.spawn(["bun", CLI, "--version"], { stdout: "pipe" });
  expect(await proc.exited).toBe(0);
  expect((await new Response(proc.stdout).text()).trim()).toBe(VERSION);
});

test("an unknown command exits non-zero", async () => {
  const proc = Bun.spawn(["bun", CLI, "no-such-command"], { stdout: "pipe", stderr: "pipe" });
  expect(await proc.exited).toBe(2);
});
