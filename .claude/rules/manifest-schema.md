---
paths:
  - "src/manifest/**"
  - "schema/**"
  - "test/fixture-site/manifest.json"
---

# Manifest schema and validation

- `src/manifest/schema.ts` (zod) is the only definition of the manifest. After changing it, run `bun run schema` and commit `schema/manifest.schema.json`; CI fails when they drift.
- A manifest change is a contract change for every site package. Keep old manifests valid (add optional fields with defaults) unless `manifestVersion` is bumped on purpose.
- Update together: SPEC §4 (shape, templates, `select`, validation rules), the "Manifest shape" section of `skill/SKILL.md`, and `test/fixture-site/manifest.json` when the fixture should use the new field.
- Validation must reject, with a precise path: off-origin URLs, unknown placeholders, literal secrets in headers, high-entropy literals, and page scripts that use fetch, XHR, cookies or storage. Add a test in `test/manifest.test.ts` for any new rejection.
- Template values must never leave their slot (URL path, query, JSON body, form body). An injection that escapes is a security bug.
