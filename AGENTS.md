# AGENTS.md — mcp-anything

Instructions for any coding agent (Claude Code, Codex, Cursor, Gemini, Copilot) working **on this repository**. Users of mcp-anything want [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md) instead.

## What this is

mcp-anything turns a website into an MCP server that works through the user's own logged-in browser session, driven by [agent-browser](https://github.com/vercel-labs/agent-browser). This repo is the **engine, CLI, builder tools and template**. Each site lives in its own repo, a **site package**: a `manifest.json` plus a one-line bin that calls `runSite` (`cuongtranba/mcp-reddit`, `mcp-facebook`, `mcp-google-maps`).

- `mcp-anything <url>` copies `template/` into `./mcp-<site>` and opens the user's agent there.
- That agent follows `skill/SKILL.md` with the `builder_*` MCP tools to probe the site and write the manifest.
- The engine replays the site's own request inside the page when it is stable, and drives the UI when it is not.
- **mcp-anything never calls an LLM.** The user's agent is the brain (SPEC D1). Never add an LLM API dependency.

The full design is in [docs/SPEC.md](docs/SPEC.md); §14 covers site packages. Milestones and their checks are in [docs/PLAN.md](docs/PLAN.md).

## Commands

```sh
bun install
bun run check            # the gate: biome check + tsc --noEmit + bun test (needs agent-browser ≥ 0.37)
bun test test/<file>     # one test file
bun run smoke            # pack the tarball, serve it with bunx, scaffold a site package from it
bun run schema           # regenerate schema/manifest.schema.json after changing src/manifest/schema.ts
bun run format           # biome format --write
bun src/cli.ts <cmd>     # run the CLI from the checkout (doctor, sites, serve, https://…)
```

Gate on the real exit code. Never pipe `bun run check` through `tail` or `head` before deciding to commit: that hides a failure.

## Environment

| Variable | Effect |
| --- | --- |
| `MCPA_HOME` | State directory (default `~/.mcp-anything`). **Set it to a temp dir when experimenting with `bun src/cli.ts`**: the default holds the owner's real logins and eval status. |
| `MCPA_STATE_KEY` | 64-hex state key instead of the OS keychain (tests and headless Linux use it). |
| `MCPA_DEBUG=1` | Same as `serve --debug`: redacted traces in `$MCPA_HOME/traces`. |
| `MCPA_AGENT_BROWSER_BIN` | agent-browser binary to use (tests point it at a fake old version). |
| `MCPA_GH_BIN` | `gh` binary used for filing reports (tests use a fake script, so no real issue is filed). |

## Map

| Path | Owns |
| --- | --- |
| `src/cli.ts` | Every command. `main(argv, scope?)`: a `SiteScope` makes it a site package's CLI. |
| `src/site-package.ts` | `runSite(dir)` and `siteScope(dir)`, used by every site package's bin. |
| `src/scaffold.ts`, `template/` | `mcp-anything <url>`: site id from the host, template copy, agent launch. |
| `src/manifest/` | zod schema (the single source of truth), `{{placeholder}}` templates, the `select` path language, semantic validation and lints, the store (one site dir, or `~/.mcp-anything/sites`). |
| `src/exec/` | Executors: in-page `request`, `ui` steps, tokens, fallback and write safety, expiry/challenge/pushback signals. |
| `src/browser/` | The only code that spawns `agent-browser`: isolation, per-site sessions and queue, rate limiter. |
| `src/auth/` | Keychain key, encrypted state, headed login, login import from Dia/Chrome, auth checks. |
| `src/probe/` | HAR capture and the redacted endpoint catalogue. |
| `src/server/` | The MCP server: site tools, `mcpa_*` management tools, `builder_*` tools, `build-site` prompt. |
| `src/evals/` | Eval runner and per-manifest-hash tool status. |
| `src/debug/`, `src/redact.ts` | Traces, failure reports, signatures, filing, redaction. |
| `src/index.ts` | The public API. Tests and site packages import only from here. |
| `skill/SKILL.md` | The builder skill shipped to users (and copied into every site package). |
| `test/` | Tests; `test/fixture-site/` is a local Bun site used by the end-to-end tests. |
| `docs/` | GETTING-STARTED (users), SPEC (design), PLAN (milestones). |

## Invariants: do not break

1. **Secrets never leave the machine.** No cookie, token, key, username or id in manifests, traces, reports, logs or test output. Redaction fails closed: a report that still contains a live secret is blocked, never "fixed and sent".
2. **Browser isolation.** The driver uses its own agent-browser config and namespace. Never `--cdp`, `--auto-connect` or `--profile` (`auth/import.ts` reads cookies from the user's browser once and is the only exception).
3. **Write safety.** No fallback after a step marked `submits`. Ambiguous writes return `OUTCOME_UNKNOWN`. Site pushback returns `RATE_LIMITED` and stops.
4. **Nothing is filed without confirmation.** Filing needs the `confirmToken` of the exact previewed body.
5. **Manifests are code.** Page scripts may not use fetch, XHR, cookies or storage (JS tripwire lint). Manifests in `~/.mcp-anything/sites` are served only after `trust`; a site package's own manifest is trusted.
6. **One schema.** `src/manifest/schema.ts` is the source; `schema/manifest.schema.json` is generated (CI fails on drift).
7. **Builder actions stay allowlisted.** No eval passthrough, network routing, cookie or state commands through `builder_act`.

## Tests

- Test shipped promises only: manifest contract, injection-safe templates, secret handling, write safety, auth lifecycle, eval status, report redaction and dedupe, the site-package and scaffold flow. Name the realistic bug a new test catches, or don't add it.
- **No mocks** (`mock`, `spyOn`, patched globals). Use the real agent-browser, the fixture site, the real MCP SDK client over stdio (`test/mcp-client.ts`) and real subprocesses. Fakes are allowed when they are real programs (the fake `gh` script in the report test).
- Import from `src/index.ts` or spawn the CLI. Poll for state (`waitFor` in `test/e2e-env.ts`); never sleep.
- Live sites never run in tests or CI.
- Per-test timeouts come from `bun test --timeout` in `package.json`; `setDefaultTimeout` applies to only one file.
- `bunfig.toml` sets the test root to `test/`, because `template/test/` belongs to generated packages.
- Some failures only appear in the full suite (shared load). Before blaming a change, compare against `HEAD` in a temporary worktree.

## Gotchas

- agent-browser rejects socket paths over 103 bytes, so tests that start a browser keep the real `HOME`.
- On macOS, temporary dirs resolve under `/private/var/…`: compare `realpath`s.
- npm drops some dot files from packages, so template files are stored as `_name` and renamed to `.name` when copied. Template placeholders are `%%name%%` (not `{{}}`, which manifests use, nor `${{ }}`, which GitHub Actions uses).
- A file added to `template/` must also go into the file list in `scripts/smoke-pack.ts`, and into the `files` of `package.json` if it is a new top-level directory.

## Working against live sites

Follow `skill/SKILL.md`, especially "Lessons from real sites". Use the user's own accounts at human pace, one site at a time, writes only on their own space and only with their consent, and stop at the first challenge or pushback. Site manifests are changed in their own repos (`../mcp-<site>`), not here.

## Changing things

- Commits go straight to `main` (the owner's choice for this repo); CI must stay green. Fetch first.
- Update in the same commit: `docs/SPEC.md` for behaviour or design, `CHANGELOG.md` for anything user-visible, `README.md` and `docs/GETTING-STARTED.md` for commands and flows, `skill/SKILL.md` and `template/AGENTS.md` for how agents build sites.
- **Release:** bump `version` in `package.json`, add a `CHANGELOG.md` entry, push to `main`, wait for green CI, then (with the owner's OK) `git tag vX.Y.Z && git push origin vX.Y.Z`. `.github/workflows/release.yml` publishes through npm trusted publishing; there is no npm token.
- Project skills for agents: `.claude/skills/verify-change` (run the gates and report), `.claude/skills/release`, `.claude/skills/mcp-anything` (the builder skill, to build a site from this checkout), `.claude/skills/agent-browser` (the browser CLI). Path-scoped rules are in `.claude/rules/`. Any agent can read these files directly.
