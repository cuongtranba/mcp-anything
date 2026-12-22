# 0006 Bun, published to npm, one-command install

Date: 2026-12-13. Status: accepted, amended. Alias: SPEC decision **D6**. Amended by [0018](0018-publish-only-through-trusted-publishing.md) (package scope and how it is published) and [0032](0032-site-packages-compile-to-one-executable.md) (Bun ≥ 1.5, compiled site packages).

## Context

Users should get a working MCP server with one command, and adding it to their client should not mean editing JSON by hand.

## Decision

- Runtime: Bun ≥ 1.4 (`engines.bun`).
- Distribution: npm, run with `bunx`.
- `install --client claude-code|claude-desktop|cursor|print` adds the server; running it twice changes nothing.

## Consequences

- The package ships TypeScript sources (`bin: src/cli.ts`) that Bun runs directly.
- `bun run smoke` proves the packed tarball runs through `bunx`.

## Sources

- [SPEC §1 D6](../SPEC.md#decisions-already-made)
- `package.json` (`engines`, `bin`, `files`)
- [`src/install.ts`](../../src/install.ts)
- [`test/install-doctor.test.ts`](../../test/install-doctor.test.ts)
- [`scripts/smoke-pack.ts`](../../scripts/smoke-pack.ts)
