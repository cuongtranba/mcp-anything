# 0021 One manifest schema: zod is the source, JSON Schema is generated

Date: 2026-12-13. Status: accepted.

## Context

Editors and site packages need a JSON Schema; the engine needs runtime parsing with defaults. Two hand-kept definitions would drift.

## Decision

- `src/manifest/schema.ts` (zod) is the only definition.
- `bun run schema` generates `schema/manifest.schema.json`; CI fails when the committed file differs.
- A schema change keeps old manifests valid (optional fields with defaults) unless `manifestVersion` is bumped on purpose.

## Sources

- [SPEC §4](../SPEC.md#4-manifest-schema-v1)
- [`scripts/gen-schema.ts`](../../scripts/gen-schema.ts), `.github/workflows/ci.yml` (schema drift step)
- [AGENTS.md](../../AGENTS.md) invariant 6, [`.claude/rules/manifest-schema.md`](../../.claude/rules/manifest-schema.md)
