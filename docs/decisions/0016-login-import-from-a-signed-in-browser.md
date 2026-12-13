# 0016 A login can be imported from a browser the user is signed in to

Date: 2026-12-13. Status: accepted. Amends [0004](0004-headed-login-encrypted-state.md). The one exception to [0010](0010-browser-isolation.md).

## Context

Logging in again in a new window is slow and some sites challenge new logins. The user is often already signed in to the site in Dia or Chrome.

## Decision

- `login --from dia|chrome` (and `importFrom` on `builder_probe_start` / `mcpa_login`) reads that site's cookies once over CDP from the user's browser.
- Only the site's own cookies are copied, into the tool's own browser; they are checked with the manifest's auth check and saved encrypted.
- A browser not signed in to the site is refused.
- `src/auth/import.ts` is the only code allowed to touch the user's browser.

## Consequences

- Some sites ignore imported cookies (Google binds sessions to the device); fall back to a headed login or read-only tools.

## Sources

- Commit `baae105`, PR [#2](https://github.com/cuongtranba/mcp-anything/pull/2)
- [`src/auth/import.ts`](../../src/auth/import.ts)
- [`test/import.e2e.test.ts`](../../test/import.e2e.test.ts)
- [AGENTS.md](../../AGENTS.md) invariant 2
