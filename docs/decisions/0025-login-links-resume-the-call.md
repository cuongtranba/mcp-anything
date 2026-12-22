# 0025 A login wall gives a login link, and the call carries on after it

Date: 2026-12-14. Status: accepted, amended. Amended by [0031](0031-allowing-a-client-includes-the-site-login.md) (login links also run while a client is approved) and [0033](0033-tools-run-on-their-own-chrome-driver.md) (the live page's frames and input stay inside the server process).
Amends: [0004](0004-headed-login-encrypted-state.md) (where the user logs in), [0024](0024-http-serving-needs-oauth-and-the-users-approval.md) (the approval code also unlocks a login page).

## Context

A tool that hits a login wall (`LOGIN_REQUIRED`, `SESSION_EXPIRED`, `CHALLENGE_REQUIRED`) used to fail, and the agent then had to call `mcpa_login`. That opened a browser window on the machine running the server, and the agent had to call the tool again. Once `serve --http` lets a client on another machine connect, a window on the server reaches no one. MCP 2026-07-28 lets a tool ask the client to open a URL (URL-mode elicitation inside `input_required`) and retry the same call; SDK v2.5 builds it (`inputRequired.elicitUrl`) and serves 2025-era clients through its shim. agent-browser 0.37 streams a session's page as JPEG frames over a loopback WebSocket and takes mouse and keyboard input on it (checked on 2026-12-14: keys sent through the stream filled and submitted a login form).

## Decision

- Login walls are still found only through the manifest (`auth.required`, `auth.expired`, `auth.challenge`, `auth.check`). No generic form detection.
- A login wall gives a **login link**: `/login/<ticket>` on the server's own origin (a loopback page of its own for stdio). The ticket is 32 random bytes, kept only as a sha256 hash, and expires with its run after 10 minutes. There is at most one open login run per site. The run behind a link uses the same login loop as `mcpa_login` (`auth.check` passes, then the state is saved encrypted).
- The **login view** decides where the user logs in. `window` (stdio and loopback, the default there): opening the link starts the login window on the server's machine, and the page follows it. `stream` (the default off loopback, or `--login-view stream`): the login browser runs headless and the page shows it live. The user's clicks and keys are relayed to it.
- In the stream view the page shows nothing until the user types the **approval code** the server printed. It is the same code that approves OAuth clients, and it is replaced after 5 wrong tries. The code gives that browser a viewer key (an HttpOnly, SameSite=Strict cookie scoped to the link). The WebSocket needs the key and the server's own Origin. Only mouse and keyboard events pass, rebuilt field by field and capped at 120 a second. Only frames and viewport status come back.
- When the call can run again safely and the client supports URL elicitation, the tool returns `input_required` with the link and HMAC-sealed state (run, site, tool, OAuth client). The retry waits for that login and then runs the call. A call can run again safely when it only reads, or when nothing reached the site (`preSend`).
- A write that may have reached the site (no `preSend`) is never run again on its own. It returns the error with the link and asks for a read check first (write safety, [0011](0011-writes-never-fall-back-after-a-possible-send.md)). Clients without URL elicitation also get the error with the link in it.
- A challenge uses the same link. The user solves it; mcp-anything never does.
- In the stream view, `mcpa_login` returns a link (or asks the client to open it) instead of opening a window on the server.

## Consequences

- The user logs in from wherever the client is, a phone included, and the agent needs no extra step after a login wall.
- The user's password goes only to the site, typed into mcp-anything's isolated browser; the server never sees a login form of its own. Over `--public-url` the keystrokes cross the TLS proxy, like the OAuth consent page.
- Someone holding a leaked link still needs the approval code, which is shown only where the server runs.
- The retry can wait up to 10 minutes. A client whose request timeout is shorter gives up, but the login still finishes, and the next call works.

## Sources

- [`src/auth/login-runs.ts`](../../src/auth/login-runs.ts), [`src/server/login-page.ts`](../../src/server/login-page.ts), [`src/server/login-wall.ts`](../../src/server/login-wall.ts), [`src/server/site-tools.ts`](../../src/server/site-tools.ts), [`src/auth/sessions.ts`](../../src/auth/sessions.ts) (`login` with `onStream`)
- [`test/login-link.e2e.test.ts`](../../test/login-link.e2e.test.ts): "a login link shows nothing without the approval code, and a forged ticket or a foreign page gets nowhere", "a remote user logs in through the link and the tool call that needed it returns its result", "a write that reached the site before its session ended is not run again after login"
- MCP specification 2026-07-28: "Elicitation" (URL mode), "Multi round-trip requests"; `@modelcontextprotocol/server` 2.5 `inputRequired.elicitUrl`
- [SPEC §8.1](../SPEC.md#81-login-links), [§15](../SPEC.md#15-http-transport-and-authorization)
