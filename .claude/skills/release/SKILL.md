---
name: release
description: Release a new version of @cuongtran001/mcp-anything to npm through the tag-triggered trusted-publishing workflow, or release a site package. Use when asked to release, publish, cut a version or tag.
---

# Release

## mcp-anything (this repo)

1. On `main`, fetched and clean. Run the `verify-change` skill.
2. Bump `version` in `package.json` (semver; pre-1.0, a breaking change bumps the minor version). Add a dated `CHANGELOG.md` entry that names breaking changes.
3. Commit, push, and wait for CI on `main` to be green (`gh run watch <id> --exit-status`).
4. **Ask the owner** before tagging: tagging publishes to npm. Then `git tag vX.Y.Z && git push origin vX.Y.Z`.
5. Watch the Release workflow (`gh run list --workflow release.yml`). It checks that the tag matches the version, runs `bun run check` and `bun run smoke`, then `npm publish` with provenance. There is no npm token: publishing works only from that workflow.
6. Confirm: `npm view @cuongtran001/mcp-anything dist-tags --prefer-online` shows the version, and `bunx @cuongtran001/mcp-anything@X.Y.Z --version` works from an empty temp dir.
7. If site packages need the new engine, raise their dependency and check their CI.

## A site package (cuongtranba/mcp-<site>)

- First publish only: npm links trusted publishing only to an existing package. Publish a placeholder once by hand (the owner confirms with their security key), then link it to `cuongtranba/mcp-<site>` and `release.yml` as a trusted publisher (`npm trust github …`, or the package's settings on npmjs.com).
- After that: bump `version`, `bun run check`, push, tag `vX.Y.Z`; the package's own `release.yml` publishes.
- Before releasing, run `bun bin/serve.ts eval` (reads), and `--writes` only with the owner's consent.
