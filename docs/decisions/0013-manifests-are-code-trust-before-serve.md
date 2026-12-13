# 0013 Manifests are code: trust before serve, a JS tripwire

Date: 2026-12-13. Status: accepted.

## Context

`extract.js` and `tokens.eval.js` run in a page that holds the user's session. A manifest copied from someone else, or written by an agent steered by page content, could read or send secrets.

## Decision

- A manifest in `~/.mcp-anything/sites` is served only after `mcp-anything trust <site>`, which prints every origin, write tool and page script. `trust.json` holds the trusted hashes.
- `builder_write` records trust after showing the diff to the user's agent.
- A site package's own manifest is trusted: running the package already runs its code.
- Validation rejects page scripts that use `fetch`, XHR, WebSocket, cookies, storage and similar APIs. This is a tripwire, not a sandbox.
- Requests and `open` steps are pinned to `site.origins`, at validation and at run time.

## Consequences

- Untrusted manifests fail with `UNTRUSTED_MANIFEST`.
- Running page JS behind an egress allowlist is deferred (SPEC §13).

## Sources

- [SPEC §4 validation, §11](../SPEC.md#11-security)
- [`src/manifest/validate.ts`](../../src/manifest/validate.ts), [`src/manifest/store.ts`](../../src/manifest/store.ts)
- [`test/server.e2e.test.ts`](../../test/server.e2e.test.ts): "an untrusted user manifest is not served"
- [`test/manifest.test.ts`](../../test/manifest.test.ts): "rejects page scripts that touch cookies or the network"
