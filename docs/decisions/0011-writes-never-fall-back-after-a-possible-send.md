# 0011 Writes never fall back after a possible send

Date: 2026-12-13. Status: accepted. Amended by [0017](0017-site-pushback-stops-the-call.md) (pushback stops reads too).

## Context

Falling back from a failed request to the UI is safe for a read. For a write, the first attempt may already have posted; a fallback would post twice.

## Decision

- Reads fall through to the next strategy on any structural failure.
- Writes fall back only when the first strategy provably sent nothing (the error is marked `preSend`): a token failed, a 4xx came back, or a UI step failed before the step marked `"submits": true`.
- Otherwise a write returns `OUTCOME_UNKNOWN` and tells the caller to check with a read tool.
- `LOGIN_REQUIRED`, `SESSION_EXPIRED`, `CHALLENGE_REQUIRED` and the other `STOPPING` classes never fall back.

## Consequences

- An ambiguous write is an error the user sees, not a silent retry.
- The skill tells agents to look for the item before retrying.

## Sources

- [SPEC §7.4](../SPEC.md#74-fallback-and-write-safety)
- [`src/exec/executor.ts`](../../src/exec/executor.ts), [`src/errors.ts`](../../src/errors.ts) (`STOPPING`)
- [`test/executor.e2e.test.ts`](../../test/executor.e2e.test.ts): "a write that times out after sending returns OUTCOME_UNKNOWN and is not retried"
- Commit `11a897b` (M3)
