# 0012 Tool status is keyed by manifest hash and decides what is served

Date: 2026-12-13. Status: accepted.

## Context

A tool that was never proven should not reach the user's agent. A proof is worthless once the manifest changes.

## Decision

- Status per tool: `unverified`, `verified`, `degraded`, `failing`, stored in `evals/<site>.json` under the manifest's sha256.
- Any manifest edit makes every tool `unverified`.
- Each strategy is evaluated on its own.
- `verified` and `degraded` tools are served. User-manifest tools that are `unverified` or `failing` are hidden unless `serve --all`.
- A site package's tools are also served while `unverified` locally: the maintainer verifies them before each release.
- A live call that falls back marks a verified tool `degraded`; `eval --drift` re-runs only degraded and failing tools.

## Consequences

- Status changes send `tools/list_changed`.
- See [flows](../flows.md#tool-status) for the states, and the open question on what `degraded` means in [decisions/README](README.md#open-questions).

## Sources

- [SPEC §5, §9](../SPEC.md#9-evals)
- [`src/evals/status.ts`](../../src/evals/status.ts), [`src/evals/runner.ts`](../../src/evals/runner.ts), [`src/server/site-tools.ts`](../../src/server/site-tools.ts)
- [`test/evals.e2e.test.ts`](../../test/evals.e2e.test.ts), [`test/server.e2e.test.ts`](../../test/server.e2e.test.ts)
- PR [#1](https://github.com/cuongtranba/mcp-anything/pull/1) notes ("Bundled manifests' tools are served while unverified locally")
