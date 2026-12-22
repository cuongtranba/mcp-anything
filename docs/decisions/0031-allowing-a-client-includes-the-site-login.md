# 0031 Allowing a client includes the site login, and the code is only for servers others can reach

Date: 2026-12-22. Status: accepted.
Amends: [0024](0024-http-serving-needs-oauth-and-the-users-approval.md) (when the approval code is needed), [0025](0025-login-links-resume-the-call.md) (login links also run while a client is approved).

## Context

Pressing "Authenticate" in an MCP client (Kanna, 2026-12-22) opened a consent page that asked for the approval code. The site packages ran in the background, so the code was in a log file and no terminal showed it. With the code typed, the client had its token, but nothing had checked the login to the site: the first tool call failed with `LOGIN_REQUIRED`. The user expected what every other "Authenticate" does: the site's login page, then back to the client.

On a server bound to loopback without a public URL, the code protects little. Web pages are refused by the `Host` and `Origin` checks, and cannot read or frame the consent page. A program running as the user can already read the server's log.

## Decision

- The consent page asks for the approval code only when others can reach the server or its login browser: off loopback, with `--public-url`, or in the `stream` login view. Otherwise the user presses Allow.
- For a site package whose manifest has `auth.required`, Allow leads to a login link for that site. The client gets its authorization code only after the login is done. A login that did not finish returns to the consent page.
- A saved login is asked of the site itself first, in a headless browser. When it still works, no window opens.
- In the stream view, the code typed on the consent page also unlocks the login page, so it is typed once.
- `mcp-anything serve --http` without a site package serves many sites, so it has no login step here. Its tools still give login links.
- `auth.check` with a `url` runs on a copy of the login session in a headless browser, when the login window's address or cookies changed and at least every 30 seconds. It never navigates the window the user types in.

## Consequences

- "Authenticate" in a client ends with a working site login, and a background server needs no terminal.
- Another program on the same computer can approve itself by posting the consent form. That program could already read the code where the server logs it. Who needs more than that uses `--login-view stream`, which keeps the code.
- The user must finish logging in within the 10 minutes a login link lasts, and the client must wait that long for its callback.

## Sources

- [`src/server/oauth.ts`](../../src/server/oauth.ts) (`SiteLogin`, `afterSiteLogin`), [`src/server/http.ts`](../../src/server/http.ts) (`needsCode`), [`src/server/login-page.ts`](../../src/server/login-page.ts), [`src/auth/login-runs.ts`](../../src/auth/login-runs.ts), [`src/auth/sessions.ts`](../../src/auth/sessions.ts) (`isLoggedIn`, `checkCopy`)
- [`test/connect.e2e.test.ts`](../../test/connect.e2e.test.ts); [`test/http.e2e.test.ts`](../../test/http.e2e.test.ts): "a server with a public URL gives no access without the approval code it printed"; [`test/session.e2e.test.ts`](../../test/session.e2e.test.ts): "a user can fill in the login form while a check that opens a page is waiting"
- [SPEC §8](../SPEC.md#8-auth-and-session-lifecycle), [§15.2](../SPEC.md#152-authorization)
