# 0018 Publish as @cuongtran001, only through npm trusted publishing

Date: 2026-12-13. Status: accepted. Amends [0006](0006-bun-published-to-npm.md).

## Context

An npm token in CI is a secret that can leak. The `@cuongtranba` scope from the first draft cannot be published to: the npm account is `cuongtran001` and no npm org `cuongtranba` exists.

## Decision

- The package is `@cuongtran001/mcp-anything`; the GitHub repo keeps its name.
- `.github/workflows/release.yml` publishes on a `v*` tag through OIDC (`id-token: write`), with provenance. No npm token exists anywhere.
- It checks the tag matches `package.json`, then runs `bun run check` and `bun run smoke`.
- Tagging publishes, so it needs the owner's OK.

## Consequences

- npm links trusted publishing only to an existing package, so each new package (including site packages) is published once by hand first.

## Sources

- Commits `d89bdf3`, `3dd6855`, `7b8ea62`; PR [#3](https://github.com/cuongtranba/mcp-anything/pull/3)
- `.github/workflows/release.yml`
- [`.claude/skills/release/SKILL.md`](../../.claude/skills/release/SKILL.md)
