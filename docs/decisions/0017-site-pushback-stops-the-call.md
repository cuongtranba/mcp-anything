# 0017 Site pushback stops the call with RATE_LIMITED

Date: 2026-12-13. Status: accepted. Amends [0011](0011-writes-never-fall-back-after-a-possible-send.md).

## Context

While building the MVP sites, Reddit refused every page for about 20 minutes after heavy probing. Falling back to the UI after a 429 only adds traffic to a site that is already pushing back.

## Decision

- An HTTP 429 from a request strategy, or a page refused with an empty HTTP error before anything was submitted, throws `RATE_LIMITED`.
- `RATE_LIMITED` is a stopping class: no other strategy runs, for reads too.
- Agents stop, tell the user and wait; never retry in a loop.

## Sources

- Commit `84eae3a`, PR [#2](https://github.com/cuongtranba/mcp-anything/pull/2) "Engine changes"
- [SPEC §2 data flow step 5](../SPEC.md#data-flow-of-a-runtime-call)
- [`test/executor.e2e.test.ts`](../../test/executor.e2e.test.ts): "an HTTP 429 from the site stops the call instead of falling back to the UI"
- [`skill/SKILL.md`](../../skill/SKILL.md) "Pushback"
