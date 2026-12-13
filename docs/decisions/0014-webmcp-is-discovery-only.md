# 0014 WebMCP is discovery only, not a strategy kind

Date: 2026-12-13. Status: accepted (a deferral).

## Context

The first plan (PLAN M3) had a `webmcp` strategy that calls a page's own WebMCP tools. In agent-browser 0.37 with Chrome 152, invoking a declarative tool times out without submitting, and the imperative `navigator.modelContext` API is not exposed.

## Decision

- Strategy kinds are `request` and `ui` only.
- The probe still lists WebMCP tools a page exposes, with their schemas.
- The JSON schema was regenerated without `webmcp`.

## Consequences

- Revisit when Chrome's WebMCP invocation works; that needs a new ADR.

## Sources

- [SPEC §7.1, §13](../SPEC.md#13-out-of-scope-for-the-mvp-planned-later)
- PR [#1](https://github.com/cuongtranba/mcp-anything/pull/1) notes ("The webmcp strategy is deferred to discovery only")
- Commit `2bc0c34`
