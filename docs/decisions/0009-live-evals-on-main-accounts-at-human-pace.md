# 0009 Live evals on the user's main accounts, at human pace

Date: 2026-12-13. Status: accepted. Alias: SPEC decision **D9**.

## Context

Throwaway accounts get flagged faster and do not show what the user will see. Using main accounts risks a ban, so traffic must look like one careful person.

## Decision

- Live evals run on the user's own accounts; the user accepts the risk.
- Per-site `limits`: minimum interval plus jitter, hourly caps, a write cap.
- One session per site; calls to a site never overlap.
- The first challenge stops every call to that site (`CHALLENGE_REQUIRED`) until the user clears it in a headed window.
- Live sites never run in tests or CI.

## Consequences

- Calls are slow by design.
- A pushback rule was added later: [0017](0017-site-pushback-stops-the-call.md).

## Sources

- [SPEC §1 D9, §12](../SPEC.md#12-risks)
- [`src/browser/limiter.ts`](../../src/browser/limiter.ts)
- [`test/limiter.test.ts`](../../test/limiter.test.ts), [`test/executor.e2e.test.ts`](../../test/executor.e2e.test.ts): "a challenge pauses every call to the site until it is solved"
