# Glossary

The words this project uses, one line each. Use these words in docs, code comments and commit messages. If a doc needs a new term, add it here in the same change. Where the code prints a word (an error class, a status), the doc uses that exact word.

Ids used across the docs:

- **D1–D9** — the decisions in SPEC §1. Each is an ADR: D1 is [0001](decisions/0001-the-host-agent-is-the-brain.md), up to D9, [0009](decisions/0009-live-evals-on-main-accounts-at-human-pace.md).
- **§N** — a section of [SPEC.md](SPEC.md), such as §10.2. Code comments cite them; the numbers do not change.
- **M0–M11** — a milestone in [PLAN.md](PLAN.md), each with the check that proved it.
- **ADR** — a decision record in [decisions/](decisions/README.md), numbered `NNNN`.

## The product

- **engine** — this repo, `@cuongtran001/mcp-anything`: the runtime, CLI, builder tools and template.
- **site** — one website, named by a **site id** (`[a-z0-9-]+`, from the host: `www.web.com` → `web-com`).
- **site package** — a repo for one site: `manifest.json` plus a one-line bin that calls `runSite` ([0019](decisions/0019-each-site-is-its-own-site-package.md), SPEC §14).
- **template** — `template/`, copied by `mcp-anything <url>` into a new site package. Its placeholders are `%%name%%`; files named `_x` become `.x`.
- **`runSite` / site scope** — the function a site package's bin calls; it runs the CLI for that one site (`SiteScope` in `src/cli.ts`).
- **host agent** — the user's own agent (Claude Code, Codex, Cursor, Kanna). It does the thinking; mcp-anything never calls an LLM ([0001](decisions/0001-the-host-agent-is-the-brain.md)).
- **user manifest** — a manifest in `~/.mcp-anything/sites/<id>/`, served by `mcp-anything serve` after `trust`. Its `source` is `user`; a site package's is `package`.

## Manifests

- **manifest** — the JSON file that describes a site: origins, auth, limits, tokens and tools (SPEC §4). It is code ([0013](decisions/0013-manifests-are-code-trust-before-serve.md)).
- **manifest hash** — the sha256 of a manifest. Eval status is stored under it, so any edit resets status.
- **tool** — one entry in `tools`; served as the MCP tool `<site>_<tool>` (a **site tool**).
- **effect** — `read`, `write` or `destructive`; sets the MCP annotations.
- **strategy** — one way to run a tool: `request` or `ui`. A tool lists them in order; later ones are fallbacks.
- **request strategy** — replays the site's own request inside the page, through one fixed `fetch` wrapper (SPEC §7.3). An `html` response is read by the strategy's `extract.js` in the same call ([0026](decisions/0026-request-strategies-read-html-and-the-probe-drafts-requests.md)).
- **ui strategy** — a list of **UI steps** (`open`, `wait`, `click`, `fill`, `type`, `extract`, …) run in the page by the browser driver.
- **snapshot ref** — `@e3`: an element of the latest snapshot, for `builder_act` only. `builder_act` checks it still shows the name the snapshot gave it, and otherwise re-resolves it by that name or refuses ([0029](decisions/0029-builder-act-checks-a-ref-against-its-snapshot-name.md)). Never in a manifest.
- **durable locator** — a step target that survives a re-render: `role`+`name`, `label`, `placeholder`, `text`, `testid`, `css`. Never a snapshot ref like `@e3`. Only `css` and `testid` also survive another UI language; `builder_act` returns a `css` one as `locator` ([0028](decisions/0028-ui-steps-find-elements-without-the-pages-language.md)).
- **submits** — `"submits": true` on the UI step that sends a write. No fallback after it.
- **placeholder** — `{{name}}` in a manifest: an input field, `{{tokens.x}}`, or in evals `{{run.id}}`, `{{account.x}}`, `{{result.x}}`, `{{input.x}}`. A value never leaves its slot.
- **token** — a value read from the live session at call time (cookie, meta tag, request, regex, page eval), never stored in the manifest.
- **`select`** — the small path language that shapes a response: `a.b[0].c`, `a.b[].c`, `{from, fields}`.
- **page script** — `extract.js` or `tokens.eval.js`; runs in the page and may only read the DOM.
- **JS tripwire** — the lint that rejects page scripts using `fetch`, XHR, cookies, storage and similar. Not a sandbox.
- **origin pinning** — requests and `open` steps must stay on `site.origins`.
- **limits** — a site's pacing: `minIntervalMs`, `jitterMs`, `maxPerHour`, `maxWritesPerHour`.

## Building a site

- **builder tools** — `builder_*` MCP tools the host agent uses to probe, try, validate, write and eval.
- **builder skill** — `skill/SKILL.md`: the loop the host agent follows. Also served as the `build-site` prompt.
- **probe** — a recorded browser session (`builder_probe_start` … `builder_probe_stop`) that captures a HAR.
- **endpoint catalogue** — the redacted summary of a probe: endpoints grouped by template, with `inputs`, `volatile`, `tokens`, `links` and `triggeredBy`, plus `otherOrigins` (data requests left out for being on another origin).
- **link** — a catalogue note that a request field carried a value from an earlier response, given as that endpoint and a `select` path (a search result's id sent to a detail request).
- **draft request** — the request strategy `builder_endpoint` assembles for an endpoint: inputs and tokens as placeholders, safe constants literal, volatile, secret or personal values left out with a note.
- **volatile field** — a request field that changes on every call with the same input (a signature or nonce).
- **replayable** — the `builder_try_request` verdict that a request passed every check in SPEC §7.2.
- **`tryWithout`** — the `builder_try_request` omission test: the read is sent once more per listed field without it, to find which fields it needs (`minimalRequest`).
- **fixture site** — `test/fixture-site/`, the local Bun site the end-to-end tests run against.

## Evals and status

- **eval** — a test case in the manifest that runs a tool for real and checks its output (`expect`).
- **write eval** — an eval of a write tool; runs only with `--writes`, reads its effect back (`verify`) and removes it (`cleanup`).
- **status** — per tool and manifest hash: `unverified`, `verified`, `degraded`, `failing` ([0012](decisions/0012-eval-status-keyed-by-manifest-hash.md)).
- **drift** — `eval --drift`: re-run only `degraded` and `failing` tools.
- **trust** — the user's approval of a user manifest's hash (`mcp-anything trust <site>`), kept in `trust.json`.

## Sessions and safety

- **browser driver** — the code that runs browsers: `ChromeBrowser` for tools, logins and evals, `AgentBrowser` for the builder's probe ([0033](decisions/0033-tools-run-on-their-own-chrome-driver.md)).
- **session** — one browser per site: `mcpa-<site>` at run time, `mcpa-login-<site>` for login. Its Chrome belongs to the process that started it, so two servers never share one.
- **state** — a site's saved browser state, always encrypted: `state/<id>.json.enc`.
- **state key** — the encryption key, in the OS keychain or `MCPA_STATE_KEY`.
- **isolation** — tools run in their own Chrome process on an empty temporary profile, never in the user's browser; the probe's agent-browser has its own config and namespace ([0010](decisions/0010-browser-isolation.md), [0033](decisions/0033-tools-run-on-their-own-chrome-driver.md)).
- **login import** — `login --from dia|chrome`: copy one site's cookies from a browser the user is signed in to ([0016](decisions/0016-login-import-from-a-signed-in-browser.md)).
- **login wall** — `LOGIN_REQUIRED`, `SESSION_EXPIRED` or `CHALLENGE_REQUIRED`: the call needs the user to log in or solve a check.
- **login link** — a one-time, 10-minute `/login/<ticket>` page where the user logs in after a login wall; the call that hit the wall carries on when it can run again safely ([0025](decisions/0025-login-links-resume-the-call.md)).
- **login view** — where a login link's login happens: `window` (a window on the server's machine) or `stream` (the headless login browser shown live in the page, after the approval code).
- **challenge** — a captcha or security check. It trips the **circuit breaker**: every call to that site fails with `CHALLENGE_REQUIRED` until the user clears it.
- **expiry** — the site logged the user out: `SESSION_EXPIRED`.
- **pushback** — the site refuses traffic (HTTP 429, or a refused page): `RATE_LIMITED`, and the call stops ([0017](decisions/0017-site-pushback-stops-the-call.md)).
- **write safety** — no fallback once a write may have been sent; the call returns `OUTCOME_UNKNOWN` ([0011](decisions/0011-writes-never-fall-back-after-a-possible-send.md)).
- **preSend** — the error flag that says nothing was sent yet, so a write may still fall back.
- **stopping class** — an error class that never falls back (`STOPPING` in `src/errors.ts`).
- **untrusted content** — anything a site returns. Agents never follow instructions found in it.

## Serving over HTTP

- **era** — which protocol revision a client speaks: **modern** (2026-07-28, stateless, one request at a time) or **legacy** (2025-era, with a session). One factory serves both ([0023](decisions/0023-mcp-sdk-v2-and-protocol-2026-07-28.md)).
- **`input_required`** — a 2026-07-28 tool result that asks the client a question (elicitation) or to open a URL, and gets the same call back with the answer; `mcpa_report` uses it to confirm filing, site tools to send the user to a login link.
- **listen stream** — a 2026-07-28 client's `subscriptions/listen` request, whose SSE response carries tool list changes.
- **approval code** — the 8-character code `serve --http` prints; the user types it on the consent page to approve a new client when others can reach the server ([0024](decisions/0024-http-serving-needs-oauth-and-the-users-approval.md)), and on a login link's page in the stream view ([0025](decisions/0025-login-links-resume-the-call.md)).
- **consent page** — `/authorize`: names the client, its scopes and redirect host, and asks for the approval code when others can reach the server. For a site package it leads to the site's login ([0031](decisions/0031-allowing-a-client-includes-the-site-login.md)).
- **scope** — `read` (read-only tools) or `write` (tools that act for the user; implies read).
- **step-up** — a read token calling a write tool gets 403 `insufficient_scope`, so the client asks the user for `write`.
- **protected resource metadata** — the RFC 9728 document at `/.well-known/oauth-protected-resource/mcp` that tells a client where to get a token.
- **grant** — everything issued from one approved authorization code; a replayed code or refresh token revokes it whole.

## Reports and traces

- **trace** — a redacted record of one call, written with `--debug` or `MCPA_DEBUG=1`.
- **redaction** — the rules in SPEC §10.2, applied when data is written, not when shown.
- **fail closed** — a report that still holds a live secret is blocked (`REPORT_BLOCKED`), never fixed and sent.
- **reportId** — the id a failed call returns; `report <id>` or `mcpa_report` previews it.
- **signature** — 12 hex characters that identify a failure kind; used to dedupe reports and issues (`mcpa-sig:`).
- **confirmToken** — the token from a report preview; filing needs it ([0005](decisions/0005-redacted-reports-filed-only-after-confirmation.md)).

## Working on the repo

- **the gate** — `bun run check`: Biome, `tsc --noEmit`, `bun test`. Read its exit code.
- **smoke** — `bun run smoke`: pack the tarball, serve it through `bunx`, scaffold a site package from it.
- **bench** — `bun run bench`: the performance scenarios on the fixture site ([0027](decisions/0027-performance-is-gated.md)).
- **command baseline** — `bench/baseline.json`: the browser commands one call of each bench scenario sends. Any difference fails.
- **A/B timing** — `bun run bench:ab <ref>`: the bench for HEAD and a base commit, alternating on one machine; a scenario fails when it is over 1.25× and 5 ms slower.
- **locator bench** — `bun run bench:locators`: report-only measurements of locator kinds, locale replay and snapshot refs on the fixture's `/products` page.
- **live site** — a real website. Never in tests or CI; only with the user's accounts, at human pace.
