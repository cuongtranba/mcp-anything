# 0003 Hybrid execution: replay the site's request, else drive the UI

Date: 2026-12-13. Status: accepted, amended. Alias: SPEC decision **D3**. Amended by [0026](0026-request-strategies-read-html-and-the-probe-drafts-requests.md) (html responses, drafted requests).

## Context

Replaying a site's own JSON or GraphQL request is fast and structured. Some requests are signed, bound to a token the page will not give up, or change often. Driving the UI works for those, but is slow and breaks on markup changes.

## Decision

- A tool lists strategies in order: `request` first, `ui` as fallback.
- A request is used only when `builder_try_request` calls it replayable (SPEC §7.2: same input twice, different input, fresh page, volatile fields handled, no challenge).
- Requests run inside the page through one fixed `fetch` wrapper with `credentials: "include"`. The rendered request goes in only as a `JSON.stringify` literal (SPEC §7.3).
- Important read tools get both strategies, so they survive an API change.

## Consequences

- The page's own cookies, TLS fingerprint and origin go with each request.
- Direct HTTP from Bun is out of scope (SPEC §13).
- Fallback rules for writes are stricter: [0011](0011-writes-never-fall-back-after-a-possible-send.md).

## Sources

- [SPEC §7](../SPEC.md#7-request-versus-ui-rules)
- [`src/exec/request.ts`](../../src/exec/request.ts), [`src/exec/page-fetch.ts`](../../src/exec/page-fetch.ts), [`src/exec/executor.ts`](../../src/exec/executor.ts)
- [`test/executor.e2e.test.ts`](../../test/executor.e2e.test.ts): "a signed request cannot be replayed, so the UI answers"; "when the API changes shape, a read falls back to the UI"
