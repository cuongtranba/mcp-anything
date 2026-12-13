# 0005 Debug traces and bug reports: redacted, filed only after confirmation

Date: 2026-12-13. Status: accepted. Alias: SPEC decision **D5**.

## Context

Site tools break when sites change. A bug report helps, but traces hold cookies, tokens and personal data, and a report goes to a public GitHub repo.

## Decision

- A failed call returns an `errorClass` and a `reportId`.
- Traces are redacted when written (SPEC §10.2); `--debug` or `MCPA_DEBUG=1` keeps them on disk.
- A report is previewed first. Filing needs the `confirmToken` of that exact preview; a changed report needs a new preview (`REPORT_UNCONFIRMED`).
- A fail-closed scan blocks any report that still holds a live cookie, token or the key (`REPORT_BLOCKED`). It is never stripped and sent.
- One local report per signature per day; a matching GitHub issue gets a comment instead.

## Consequences

- Nothing reaches GitHub without the user seeing the exact text.
- Tests use dry-run filing and a fake `gh` program, so no test files an issue.

## Sources

- [SPEC §10](../SPEC.md#10-debug-mode-and-self-report)
- [`src/server/report-tool.ts`](../../src/server/report-tool.ts), [`src/debug/`](../../src/debug/), [`src/redact.ts`](../../src/redact.ts)
- [`test/report.e2e.test.ts`](../../test/report.e2e.test.ts)
- PR [#1](https://github.com/cuongtranba/mcp-anything/pull/1) (M7 notes)
