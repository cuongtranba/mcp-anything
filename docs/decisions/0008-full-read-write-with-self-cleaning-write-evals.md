# 0008 Full read/write in the MVP; write evals post for real and clean up

Date: 2026-12-13. Status: accepted. Alias: SPEC decision **D8**.

## Context

Read-only tools would be safer, but users want to post, comment and delete. A write tool that is never run cannot be called proven.

## Decision

- Write and destructive tools run like read tools.
- Every write tool needs an eval with a `cleanup` (or `evalWrites: false` with a reason); validation rejects one without.
- Write evals run only with `--writes` / `writes: true`, on the user's own space (SPEC §9.4).
- A failed cleanup fails the run and lists the leftover item.

## Consequences

- A tool is `verified` only when its writes were read back and cleaned up.
- Write safety at run time: [0011](0011-writes-never-fall-back-after-a-possible-send.md).

## Sources

- [SPEC §1 D8, §9](../SPEC.md#9-evals)
- [`src/evals/runner.ts`](../../src/evals/runner.ts)
- [`test/evals.e2e.test.ts`](../../test/evals.e2e.test.ts): "write evals post through every strategy and clean up after themselves"
- [`test/manifest.test.ts`](../../test/manifest.test.ts): "requires write tools to have a cleanup eval"
