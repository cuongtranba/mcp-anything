# 0020 Commits go straight to main

Date: 2026-12-13. Status: accepted.

## Context

M1–M10 were delivered as stacked pull requests (PLAN "Delivery", PRs #1–#4). From 0.2.0 on (`9c025f5` and later) work went straight to `main`, and AGENTS.md records it as the owner's choice.

## Decision

- Fetch first, commit to `main`, keep CI green.
- A task may still use a branch and a pull request when the owner asks for one.

## Consequences

- Every commit must pass `bun run check` on its own tree before it is pushed.
- PLAN's PR table is history, not current practice.

## Sources

- [AGENTS.md "Changing things"](../../AGENTS.md#changing-things) (added in `13ef273`)
- [PLAN "Delivery"](../PLAN.md#delivery), PRs [#1](https://github.com/cuongtranba/mcp-anything/pull/1)–[#4](https://github.com/cuongtranba/mcp-anything/pull/4)
