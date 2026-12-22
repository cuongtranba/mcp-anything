# 0027 Performance is gated: an exact command baseline, and timing against the base commit

Date: 2026-12-14. Status: accepted, amended. Amended by [0033](0033-tools-run-on-their-own-chrome-driver.md) (the baseline counts browser commands; tools no longer run agent-browser).

## Context

A tool call's cost is mostly agent-browser commands: each one is a process spawn and a round trip to the browser. Nothing tracked how many a call sends or how long it takes, so a change that added a command to every call, or a slow step, could land unseen. Wall times depend on the machine: the owner's Mac and the GitHub runner differ several times over, so a committed table of milliseconds cannot gate both. The agent-browser command count of a call is exact and the same on every machine. On the fixture site a warm request read takes about 9 ms, so a few milliseconds of noise is a large share of it (measured on 2026-12-14: the same commit gave 8.7 and 10.2 ms medians in two runs).

## Decision

- `bench/run.ts` runs fixed scenarios against the local fixture site, with the real agent-browser, through the public API: a cold read (the browser launches with the saved login), a warm request read, a GraphQL read, a request write, a read that falls back to the UI, and `serve` from spawn to the answer of `tools/list`. A scenario fails when a different strategy answers.
- **Command counts are gated exactly.** `bench/baseline.json` holds the agent-browser commands one call of each scenario sends. Any difference fails, an improvement too, so the baseline always holds the current count. `bun run bench:update` rewrites it, and the commit says why the count changed.
- **Timing is gated against the base commit, never against stored numbers.** `bench/ab.ts <base-ref>` runs the bench for HEAD and for the base commit on the same machine, in alternating order over 3 rounds. A scenario fails when its median is over 1.25× the base's and more than 5 ms slower. The base runs this checkout's harness and fixture against its own engine (`--src`).
- CI runs `bench:ab` in a `perf` job on every push to `main` (against the commit before the push) and on every pull request (against its base). The job must pass, like `check`.
- When the base engine cannot run the harness (its public API differs), timing is not compared, with a warning; command counts are still gated.

## Consequences

- An added agent-browser command in a call path fails CI on any machine, with the scenario named.
- A slowdown fails only when it is relative and absolute at once; small creep under 25% per push is not caught by timing. Counts and the step summary of each run are the record to look back at.
- The `perf` job runs beside `check`, so it adds little to CI's wall time; on the owner's Mac three rounds take about a minute and a half.
- Live sites stay out of it: only the fixture site is measured ([0015](0015-tests-use-real-programs-not-mocks.md), AGENTS.md "Tests").

## Sources

- [`bench/run.ts`](../../bench/run.ts), [`bench/ab.ts`](../../bench/ab.ts), [`bench/baseline.json`](../../bench/baseline.json), [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) (`perf` job)
- [`src/browser/driver.ts`](../../src/browser/driver.ts): `AgentBrowser.observe`, which the bench counts commands with
- Trial on 2026-12-14, against b180562: a 30 ms sleep added to `runRequestStrategy` failed the timing gate (read_request 10.4 → 41.0 ms); one extra `get url` command in it failed the count gate in five scenarios; the unchanged commit against itself passed (largest change 16%, read_graphql 8.7 → 10.2 ms).
