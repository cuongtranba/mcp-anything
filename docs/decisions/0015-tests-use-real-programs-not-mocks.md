# 0015 Tests use real programs, not mocks

Date: 2026-12-13. Status: accepted.

## Context

The risky parts are the seams: agent-browser, the browser, the MCP protocol, the filesystem and `gh`. A mock of any of them keeps passing when the real one changes.

## Decision

- No `mock`, `spyOn` or patched globals.
- End-to-end tests run the real agent-browser against `test/fixture-site/`, and the real MCP SDK client over stdio.
- A fake is allowed only when it is a real program (the fake `gh` script, an old-agent-browser script).
- Tests import `src/index.ts` or spawn the CLI.
- Poll with `waitFor`; never sleep.
- Live sites never run in tests or CI.

## Consequences

- The suite is slow and needs agent-browser ≥ 0.37 and Chrome.
- Some failures show only under full-suite load; compare against `HEAD` in a worktree first.

## Sources

- [PLAN "Test policy"](../PLAN.md#test-policy-applies-throughout), [SPEC §9.5](../SPEC.md#95-repo-tests-deterministic-offline)
- [AGENTS.md "Tests"](../../AGENTS.md#tests), [`.claude/rules/tests.md`](../../.claude/rules/tests.md)
- PR [#1](https://github.com/cuongtranba/mcp-anything/pull/1) "Validation"
