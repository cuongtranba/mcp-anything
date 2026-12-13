# 0019 Each site is its own site package; `mcp-anything <url>` scaffolds one

Date: 2026-12-13. Status: accepted. Amends [0002](0002-one-engine-one-manifest-per-site.md) and [0007](0007-mvp-sites-google-maps-facebook-reddit.md).

## Context

In 0.1.0 the Reddit, Facebook and Google Maps manifests were bundled in this repo. A fix to one site then waited for an engine release, and anyone building a new site had no place of their own to put it.

## Decision

- mcp-anything is the engine, CLI, builder and `template/`.
- Each site lives in its own repo: `manifest.json` plus a one-line bin that calls `runSite(dir)`.
- `mcp-anything <url>` copies `template/` into `./mcp-<site>`, runs `bun install`, and opens the user's agent there with the build task.
- `runSite` serves only that site, hides the builder unless `--builder`, trusts the package's manifest, and `install` names the entry after the bin.
- Template files are stored as `_name` (npm drops some dot files) and use `%%name%%` placeholders.

## Consequences

- Breaking in 0.2.0: `mcp-anything serve` serves only `~/.mcp-anything/sites`.
- `runSite` is a public contract for published site packages; changing it needs a CHANGELOG entry and a check of the three site repos.

## Sources

- Commits `9c025f5`, `c3012a7`; [CHANGELOG 0.2.0](../../CHANGELOG.md)
- [SPEC §14](../SPEC.md#14-site-packages-and-mcp-anything-url), [PLAN M11](../PLAN.md#m11--engine-and-template-one-repo-per-site-020)
- [`src/site-package.ts`](../../src/site-package.ts), [`src/scaffold.ts`](../../src/scaffold.ts)
- [`test/site-package.e2e.test.ts`](../../test/site-package.e2e.test.ts)
