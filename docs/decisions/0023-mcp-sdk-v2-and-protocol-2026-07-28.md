# 0023 The MCP server uses SDK v2 and speaks protocol 2026-07-28 and the 2025 revisions

Date: 2026-12-13. Status: accepted.

## Context

The latest MCP revision is 2026-07-28. It makes Streamable HTTP stateless: no `Mcp-Session-Id`, no GET stream, a `_meta` envelope on every request, change notifications on `subscriptions/listen` streams, and elicitation through `input_required` results instead of server-to-client requests. `@modelcontextprotocol/sdk` 1.32.2, the last v1 release, stops at 2025-11-25. The official v2 SDK (`@modelcontextprotocol/server` and `@modelcontextprotocol/client` 2.5.0, 2026-12-08) implements 2026-07-28 and still serves 2025-era clients.

## Decision

- The engine depends on `@modelcontextprotocol/server`; tests and scripts use `@modelcontextprotocol/client` (a dev dependency). `@modelcontextprotocol/sdk` is gone.
- One factory (`createApp().build()` in `src/server/server.ts`) builds every server instance over one shared runtime: one per stdio connection (`serveStdio`), one per 2026-07-28 HTTP request, one per 2025-era HTTP session.
- stdio serves both eras (`serveStdio`, `legacy: "serve"`).
- Tools that need the user's answer return `input_required` (`mcpa_report` asks before filing); the SDK's legacy shim turns that into an `elicitation/create` request for 2025-era clients on stdio and HTTP sessions.

## Consequences

- Clients pinned to 2026-07-28 can connect; older clients keep working.
- A tool's client info and capabilities come from the request's envelope (2026-07-28) or from initialize (2025), through `CallContext` in `src/server/tooldef.ts`.
- The v2 SDK needs zod ^4.2 (the engine already uses zod 4).

## Sources

- MCP specification 2026-07-28, "Transports: Streamable HTTP"; TypeScript SDK v2 docs, "Upgrade to v2" and "Serving: HTTP".
- [`src/server/server.ts`](../../src/server/server.ts), [`src/server/report-tool.ts`](../../src/server/report-tool.ts), [`package.json`](../../package.json)
- [`test/http.e2e.test.ts`](../../test/http.e2e.test.ts) "an approved client lists and calls tools over 2026-07-28 and over 2025-era sessions"
