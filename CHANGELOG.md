# Changelog

## 0.1.0 — 2026-12-13

First release.

- **Manifests:** a JSON format for a site's tools, each with request and UI strategies, evals, limits and an auth check, validated against `schema/manifest.schema.json`.
- **Runtime:** an MCP server (`serve`) that runs the tools through agent-browser in an isolated browser session per site, with encrypted saved logins (key in the OS keychain), write safety (`OUTCOME_UNKNOWN` after a submit, `RATE_LIMITED` on site pushback) and tool exposure that follows eval status.
- **Builder:** tools, a `build-site` prompt and a skill that let your own agent probe a site, write a manifest and prove each tool with evals.
- **CLI:** `install`, `doctor`, `login`, `logout`, `trust`, `eval` and `report` (redacted bug reports, filed only after you confirm).
- **Bundled sites:**
  - **Reddit:** search, read posts, post, comment, delete.
  - **Google Maps:** search places, read a place (read-only).
  - **Facebook:** list your posts, post with the audience always set to Only me, delete.
