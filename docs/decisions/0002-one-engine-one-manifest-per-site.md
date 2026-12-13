# 0002 One engine, one declarative manifest per site

Date: 2026-12-13. Status: accepted, amended. Alias: SPEC decision **D2**. Amended by [0019](0019-each-site-is-its-own-site-package.md) (site packages, 0.2.0).

## Context

Each website needs its own tools. Writing code per site would make every site a new program to review and ship. A declarative file per site keeps the engine shared and the per-site part small.

## Decision

- The engine is one package: `@cuongtran001/mcp-anything`.
- A site is one `manifest.json` (SPEC §4), validated by one zod schema.
- The engine turns each manifest tool into an MCP tool named `<site>_<tool>`.

### History of the wording

- First recorded as "One runtime, many manifests: `serve` loads one declarative manifest per site" (commit `990d55e`).
- Reworded in `c3012a7` (0.2.0) to "One engine, one manifest per site", when each site moved to its own repo. That change is [0019](0019-each-site-is-its-own-site-package.md).

## Consequences

- A manifest is a contract for every site package; schema changes must keep old manifests valid ([0021](0021-one-manifest-schema-source.md)).
- Page scripts inside a manifest still run code in the user's session, so manifests are treated as code ([0013](0013-manifests-are-code-trust-before-serve.md)).

## Sources

- [SPEC §1 D2, §4](../SPEC.md#4-manifest-schema-v1)
- [`src/manifest/schema.ts`](../../src/manifest/schema.ts)
- `git log -p docs/SPEC.md`: `990d55e`, `c3012a7`
