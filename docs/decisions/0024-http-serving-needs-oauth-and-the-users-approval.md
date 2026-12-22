# 0024 HTTP serving needs OAuth and the user's approval

Date: 2026-12-13. Status: accepted, amended. Amended by [0025](0025-login-links-resume-the-call.md) (the approval code also unlocks a streamed login page) and [0031](0031-allowing-a-client-includes-the-site-login.md) (the code is only for servers others can reach; allowing a client includes the site login).

## Context

A local MCP server over HTTP can be reached by any program on the machine, and by web pages through DNS rebinding, while it holds the user's logged-in sessions. The MCP authorization spec (2026-07-28) makes an HTTP server an OAuth 2.1 resource server: RFC 9728 protected resource metadata, a `WWW-Authenticate` challenge, audience-bound tokens (RFC 8707), PKCE S256, no token passthrough. The SDK verifies tokens but issues none; mcp-anything has no account system and calls no outside service (D1, [0005](0005-redacted-reports-filed-only-after-confirmation.md)).

## Decision

- `serve --http` binds `127.0.0.1` by default, checks `Host` against its own names and `Origin` against loopback (plus `--public-url`), and answers 403 otherwise.
- The server is also its own OAuth 2.1 authorization server (`src/server/oauth.ts`): authorization code with PKCE S256 only, Client ID Metadata Documents (fetched over https, never from private hosts) and dynamic client registration, public clients only, RFC 9207 `iss` in the redirect.
- The user approves each client on a consent page by typing the **approval code** the server printed when it started. Five wrong codes replace it.
- Tokens are opaque, bound to the server's `/mcp` URL, and stored only as sha256 hashes in `~/.mcp-anything/oauth/<server>.json` (0600). Access tokens last an hour; refresh tokens rotate on every use, and a replayed refresh token or authorization code revokes its whole grant.
- Two scopes: `read` (read-only tools) and `write` (everything else, which implies read). The 401 challenge asks for `read`; calling a tool that is not read-only with a read token returns 403 `insufficient_scope` with `scope="read write"`.
- A 2025-era session belongs to the OAuth client that opened it.
- `--no-auth` exists for loopback only. Off loopback the server needs `--public-url https://…` (a TLS proxy in front).
- `clients` lists approved clients; `clients revoke <id>|all` ends their access.

## Consequences

- Any MCP client that supports OAuth can connect without a shared secret in its config.
- The approval code proves that whoever approves can see the server's terminal; a web page cannot read tokens (no CORS for foreign origins) or frame the consent page.
- stdio is unchanged and needs no authorization (the spec says stdio takes credentials from its environment).
- It stays a personal tool (SPEC §1 non-goals): one user approves their own clients; `--public-url` is for reaching your own machine, not for hosting others.

## Sources

- MCP specification 2026-07-28: "Authorization", "Security Best Practices"; RFC 9728, RFC 8414, RFC 8707, RFC 9207, OAuth 2.1 draft.
- [`src/server/http.ts`](../../src/server/http.ts), [`src/server/oauth.ts`](../../src/server/oauth.ts), [`src/cli.ts`](../../src/cli.ts) (`serve --http`, `clients`)
- [`test/http.e2e.test.ts`](../../test/http.e2e.test.ts): "a request without a token gets 401 …", "a web page from another origin, or a rebound host name, is refused", "approval needs the code the server printed", "a read token calling a tool that acts for the user gets 403 …", "refresh tokens rotate …", "clients revoke all …", "off loopback it refuses …"
- [SPEC §15](../SPEC.md#15-http-transport-and-authorization)
