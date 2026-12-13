# 0007 MVP eval targets: Google Maps, Facebook, Reddit

Date: 2026-12-13. Status: accepted, amended. Alias: SPEC decision **D7**. Amended by [0019](0019-each-site-is-its-own-site-package.md): the three sites ship as their own site packages, not bundled.

## Context

The engine needed real sites to prove it. These three have no usable public API for a person's own account (SPEC §1).

## Decision

- Build and eval manifests for Reddit, Google Maps and Facebook (personal profile) in the MVP (M9).

## What shipped

From PR [#2](https://github.com/cuongtranba/mcp-anything/pull/2) (narrower than the M9 plan in [PLAN.md](../PLAN.md)):

- Reddit: search, read posts, post, comment, delete.
- Google Maps: search places, read a place. Read-only: Google binds sessions to the device, so imported cookies do not log in.
- Facebook: list your posts, post (always "Only me"), delete.

## Consequences

- Lessons from these builds are in the skill's "Lessons from real sites".
- Since 0.2.0 the manifests live in `cuongtranba/mcp-reddit`, `mcp-facebook`, `mcp-google-maps`.

## Sources

- [SPEC §1 D7](../SPEC.md#decisions-already-made), [PLAN M9](../PLAN.md#m9--mvp-site-manifests-built-with-the-builder-loop)
- PR [#2](https://github.com/cuongtranba/mcp-anything/pull/2), [CHANGELOG 0.1.0, 0.2.0](../../CHANGELOG.md)
