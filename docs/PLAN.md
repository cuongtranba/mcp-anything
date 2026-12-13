# mcp-anything — MVP Plan

This is the milestone record for 0.1.0 and 0.2.0: what each milestone built and the check that proved it. Milestone ids (M0–M11) stay as they are. Decisions made along the way are in [decisions/](decisions/README.md); the PR-per-milestone delivery below was the practice until 0.1.0, and commits now go to `main` ([ADR 0020](decisions/0020-commits-go-straight-to-main.md)).

Each milestone ends with a **check** that proves it. Every milestone also has to pass the shared gate, `bun run check` (Biome format and lint, `tsc --noEmit`, `bun test`), on the current tree. Section numbers (§) refer to [SPEC.md](SPEC.md).

## Delivery

| PR | Branch | Milestones | Needs the user |
|----|--------|------------|----------------|
| initial commit on `main` | `main` | M0 | — |
| PR 1: engine | `feat/engine` | M1–M8 | — |
| PR 2: MVP sites | `feat/sites-mvp` | M9 | Headed logins to Reddit, Facebook and Google; consent for write evals |
| Release | `release/0.1.0` | M10 | One local `npm publish` to create the package (npm trusted publishing can only be set up on an existing package), then `npm trust github` |

## Milestones

### M0 — Scaffold and public repo
`git init`, Apache-2.0 `LICENSE`, `package.json` (`@cuongtran001/mcp-anything`, `bin: { "mcp-anything": "src/cli.ts" }`, `engines.bun >=1.4`), `tsconfig.json` (strict), `biome.json`, `bunfig.toml`, `.gitignore` (state, HAR, `.env`), a README stub with the ToS and account-risk notice, these docs, and a GitHub Actions workflow (Bun, `agent-browser install`, `bun run check`). Create the public repo `cuongtranba/mcp-anything`, push the initial commit, and create the labels `bug` and `auto-report`.
**Check:** `bun run check` passes locally on the empty test suite. `gh repo view cuongtranba/mcp-anything` shows the repo as public. The first CI run is green.

### M1 — Manifest schema, validator, lint
A zod schema (§4), the template parser and renderer, the `select` path language, semantic validation (origins, placeholders, eval inputs, write evals), the no-secrets lint, the JS tripwire lint, the generated `schema/manifest.schema.json` and `src/index.ts` public exports.
**Check:** tests through the package entry point cover these cases: a valid manifest loads; an off-origin URL, an unknown placeholder, a literal secret header and a high-entropy literal are each rejected with a precise path; an input like `a&b=c` or `"}` stays inside its query, path or JSON slot; `select` mapping returns the expected records. `bun run schema` is stable (no diff in CI).

### M2 — Browser driver, isolation, keychain, encrypted state
A typed wrapper over `agent-browser --json` with its own config file, namespace and session per site, a serial queue per site, the rate limiter, and a keychain key through `Bun.secrets` (or `MCPA_STATE_KEY`). The fixture site gets a login and a session cookie.
**Check (e2e, real agent-browser):** a login against the fixture saves `state/fixture.json.enc`; the file isn't valid JSON (it is encrypted) and contains no cookie value; a fresh headless session loaded from it reaches the protected page. A test with a temporary `HOME` whose `~/.agent-browser/config.json` sets `cdp` shows that the driver still launches its own browser.

### M3 — Executors and session lifecycle
`request` (the in-page fetch wrapper), `tokens` (cookie, meta, regex, eval and request sources, with TTL), `ui` steps with durable locators, `webmcp`, strategy fallback, the write-safety rules (§7.4), expiry and challenge detection, the circuit breaker, and periodic re-saving of state. The fixture gains a JSON search, GraphQL, a write behind a CSRF meta token, a signed endpoint, a challenge page and an expiry toggle.
**Check (e2e):** fixture tools return the expected structured output through `request`; the CSRF write succeeds through a token; the signed endpoint fails its request and is served by `ui` (the result reports `strategy: "ui"`); the expiry toggle gives `SESSION_EXPIRED`; after the challenge page, every call fails fast with `CHALLENGE_REQUIRED` until the site is logged in again; a write that times out after submitting returns `OUTCOME_UNKNOWN` and the fixture records only one write.

### M4 — Runtime MCP server
`serve` loads user manifests (in 0.1.0 also bundled ones, moved out in M11) and enforces trust. It registers `<site>_<tool>` with input and output schemas and annotations, adds `mcpa_sites`, `mcpa_login`, `mcpa_logout` and `mcpa_eval`, handles exposure by status, and sends `list_changed`.
**Check (e2e via the MCP SDK client over stdio):** `tools/list` shows the fixture tools with correct annotations and schemas; `tools/call` returns `structuredContent` that validates against the output schema; an untrusted manifest isn't served until `mcp-anything trust`; unverified tools are hidden without `--all`.

### M5 — Probe, capture, builder tools, skill
`builder_probe_start`, `builder_act`, `builder_probe_stop`, `builder_endpoint`, `builder_try_request`, `builder_try_ui`, `builder_validate` and `builder_write`; the endpoint catalogue (grouping, path templating, GraphQL operations, volatile-field detection, correlation with actions, WebMCP); the redactor (§10.2); `skill/SKILL.md` and the `build-site` prompt.
**Check (e2e):** probing the fixture with two searches gives one templated search endpoint whose `q` is tagged `input`; the GraphQL operation is grouped by name; the signed endpoint is flagged volatile; `builder_try_request` returns a *replayable* verdict for search and *not replayable (volatile: sig)* for the signed endpoint; no catalogue output contains the fixture's session cookie or CSRF value; the raw HAR is gone after `probe_stop`. **Dogfood:** following only the skill, a host agent builds the fixture manifest end to end. The transcript notes go in the PR.

### M6 — Eval runner, status, drift
Assertions, `verify` and `cleanup`, runs per strategy, `evals/<site>.json` keyed by manifest hash, the `verified`/`degraded`/`failing` statuses, `eval --drift`, `--writes` gating, and `builder_eval`.
**Check (e2e):** all fixture evals pass, and the tools become `verified` and appear in `tools/list`; a write eval with a cleanup leaves no record in the fixture; changing the fixture markup (a fixture flag) makes a live call fall back and marks the tool `degraded`, and `eval --drift` then reports the failing strategy; editing the manifest resets the status to `unverified`.

### M7 — Debug traces and self-report
Debug traces written already redacted, `reportId` on errors, report assembly (§10.3), the signature, local dedupe, `gh` search and create or comment, URL fallback, `mcpa_report` with `confirmToken`, CLI `report` with `y/N`, and a dry-run mode.
**Check:** redaction tests with planted secrets (cookie, bearer, CSRF, email, phone, a long numeric id, the username) show none survive; the fail-closed scan blocks a report that contains a live cookie value; two failures that differ only in timestamps and ids share a signature; `file` without the matching `confirmToken` is refused; dry-run filing produces the exact `gh` arguments, and a URL under 7,500 characters when `gh` isn't logged in. No test files a real issue.

### M8 — CLI: install, login, doctor
`install --client claude-code|claude-desktop|cursor|print [--skill]`: Claude Code through `claude mcp add`, Claude Desktop and Cursor by merging their JSON config (with a backup), `print` for any other client. Also `login`, `logout`, `sites` and `doctor` (agent-browser version, Chrome, keychain, plaintext-state warning, isolation).
**Check:** with a temporary `HOME`, `install --client cursor` and `--client claude-desktop` add exactly one entry and keep the existing ones (running it twice changes nothing); `doctor` exits non-zero and names the problem when agent-browser is too old or a plaintext state file exists; `bunx` from the packed tarball (`bun pm pack`) starts `serve` and answers `tools/list`.

**→ Open PR 1** after `bun run check` and CI pass.

### M9 — MVP site manifests (built with the builder loop)
Using the skill and builder tools against the user's logged-in sessions:
- **Reddit:** `search_posts`, `list_subreddit_posts`, `get_post` (with comments), `get_user`, `create_post`, `comment`, `vote`, `delete`.
- **Google Maps:** `search_places`, `get_place`, `get_directions`, `save_place`, `unsave_place`.
- **Facebook:** `get_feed`, `get_profile_posts`, `search`, `get_post`, `create_post` (privacy argument, default *Only me*), `comment`, `delete_post`.

Each ships with read evals and self-only write evals (§9.4) and conservative `limits` (§12).
**Check:** after the user logs in to each site (`mcp-anything login <site>`), `mcp-anything eval <site> --writes` reports every tool `verified` for every listed strategy, and no eval leftovers remain. The output is pasted into the PR. Facebook runs last and on its own, and the run stops at the first challenge. If a site's tool can't be verified, it ships marked `unverified` with the reason, rather than being dropped silently.

**→ Open PR 2.**

### M10 — Release 0.1.0
Version, changelog, README quick start (`bunx @cuongtran001/mcp-anything install --client claude-code`), and a tag-triggered release workflow that publishes through npm trusted publishing (OIDC, with provenance). npm can only set up trusted publishing on a package that exists, so the first version is published once by hand.
**Check:** in a clean temporary directory, `bunx @cuongtran001/mcp-anything@0.1.0 --version` prints 0.1.0, and `install --client print` prints a working config.

## Test policy (applies throughout)

No mocks. Every end-to-end test uses the real agent-browser, a real local fixture site and the real MCP SDK client. Tests import the package entry point or spawn the CLI. Each test protects a shipped promise: manifest contract, injection-safe templates, secret handling, write safety, auth lifecycle, eval status, or report redaction and dedupe. Live sites are never hit in CI.

### M11 — Engine and template; one repo per site (0.2.0)
`mcp-anything <url>` scaffolds a site package from `template/` and opens the user's agent in it; `runSite` gives a site package the whole CLI for its one site; the Reddit, Facebook and Google Maps manifests move to `cuongtranba/mcp-reddit`, `mcp-facebook` and `mcp-google-maps` (SPEC §14).
**Check:** `test/site-package.e2e.test.ts` (a scaffolded package's builder writes its `manifest.json`, its server then serves only that site, and `install` adds it as its own MCP server); `bun run smoke` scaffolds from the packed tarball with every template file present; each site repo's `bun run check` passes in CI against the published 0.2.0, and its package serves its tools with `bunx`.
