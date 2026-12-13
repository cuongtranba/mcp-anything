# 0001 The host agent is the brain; mcp-anything never calls an LLM

Date: 2026-12-13. Status: accepted. Alias: SPEC decision **D1**.

## Context

Turning a website into MCP tools needs judgment: naming tools, picking parameters, reading traffic, writing evals. That judgment could live in mcp-anything (an LLM API call) or in the agent the user already runs.

## Decision

- mcp-anything ships builder MCP tools, a skill and the `build-site` prompt.
- The user's own agent (Claude Code, Codex, Cursor, Kanna) does the thinking through them.
- mcp-anything has no LLM API dependency and needs no LLM API key.
- `mcp-anything <url>` only hands the user's agent a ready workspace; it does not think.

## Consequences

- No API key, no model cost, no prompt drift inside the engine.
- Build quality depends on the user's agent and on how well `skill/SKILL.md` teaches the loop.
- A change that adds an LLM SDK breaks this decision. It needs a new ADR first.

## Sources

- [SPEC §1, D1](../SPEC.md#decisions-already-made)
- [AGENTS.md](../../AGENTS.md) ("mcp-anything never calls an LLM")
- `package.json` dependencies: MCP SDK, ajv, zod
- [`src/scaffold.ts`](../../src/scaffold.ts) (`buildPrompt`, `agentCommand`)
- [`skill/SKILL.md`](../../skill/SKILL.md)
