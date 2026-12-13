# mcp-anything docs

Start from what you want to do.

## Use it

- [README](../README.md) — what it is, the risks, commands.
- [Getting started](GETTING-STARTED.md) — install, use a ready-made site, build your own, troubleshooting.

## Build a site with it

- [Builder skill](../skill/SKILL.md) — the loop your agent follows, the manifest shape, lessons from real sites.
- [Site package guide](../template/AGENTS.md) — what a new site package holds (this copy has `%%placeholders%%`).
- [Manifest JSON Schema](../schema/manifest.schema.json) — for editors.

## Work on it

- [Contributing](contributing.md) — set up, find precedent, update docs, validate, commit.
- [AGENTS.md](../AGENTS.md) — repo map, commands, invariants, gotchas; read by every agent.
- [SPEC](SPEC.md) — the design: architecture, manifest, tools, request vs UI, auth, evals, redaction, security, site packages.
- [Flows](flows.md) — the main lifecycles as diagrams, with their code and tests.
- [Decisions](decisions/README.md) — numbered ADRs, open questions, proposals.
- [Glossary](glossary.md) — the words we use.
- [Writing style](writing-style.md) — how to write docs and agent guidance here.
- [PLAN](PLAN.md) — milestones M0–M11 and the check that proved each.
- [CHANGELOG](../CHANGELOG.md) — what changed in each release.

## For agents

- Read [AGENTS.md](../AGENTS.md) first; `CLAUDE.md` imports it for Claude Code.
- Path-scoped rules: [`.claude/rules/`](../.claude/rules/).
- Project skills: [`.claude/skills/`](../.claude/skills/) (`verify-change`, `release`, `mcp-anything`, `agent-browser`).
- [`llms.txt`](../llms.txt) lists these docs for tools that read it.

## Ids that stay

These are linked from code, rules, PRs and other repos, so they never change:

- Doc paths: `docs/SPEC.md`, `docs/PLAN.md`, `docs/GETTING-STARTED.md`.
- SPEC sections `§1`–`§14`, decisions `D1`–`D9` (now ADRs 0001–0009), milestones `M0`–`M11`, ADR numbers.
