---
paths:
  - "template/**"
  - "src/scaffold.ts"
  - "src/site-package.ts"
  - "scripts/smoke-pack.ts"
---

# Template and site packages

- `template/` is copied by `mcp-anything <url>`. Placeholders are `%%id%%`, `%%url%%`, `%%host%%`, `%%package%%`, `%%bin%%`, `%%corePackage%%` and `%%coreVersion%%`. A new one must be added to `vars` in `src/scaffold.ts`.
- A file or directory named `_x` becomes `.x` (npm drops some dot files from packages). Don't add real dot files under `template/`.
- Every template file must be in the file list checked by `scripts/smoke-pack.ts`, which proves it survives `npm pack`.
- `template/AGENTS.md` and `template/README.md` speak to the agent and the users of a *site package*, not to this repo.
- `runSite` behaviour (SPEC §14.2) is a public contract used by published site packages: `serve` without `--builder` hides the builder, `install` names the entry after the bin, the package's manifest is trusted. Changing it needs a CHANGELOG entry and a check of the three site repos.
- `test/site-package.e2e.test.ts` covers the scaffold → builder_write → serve → install flow. Keep it passing; extend it for new behaviour.
