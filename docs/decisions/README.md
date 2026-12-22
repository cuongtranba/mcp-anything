# Decisions

One file per decision. The newest has the highest number. A decision changes only by a new decision that names the old one. Numbers are never reused or renumbered.

The first nine are the decisions SPEC §1 calls D1–D9; the SPEC table keeps those ids and links here.

## Index

- **[0001](0001-the-host-agent-is-the-brain.md)** (D1) — The host agent is the brain; mcp-anything never calls an LLM. _accepted._
- **[0002](0002-one-engine-one-manifest-per-site.md)** (D2) — One engine, one declarative manifest per site. _accepted, amended._
- **[0003](0003-hybrid-execution-request-then-ui.md)** (D3) — Hybrid execution: replay the site's request, else drive the UI. _accepted, amended._
- **[0004](0004-headed-login-encrypted-state.md)** (D4) — Headed login once, encrypted state, key in the OS keychain. _accepted, amended._
- **[0005](0005-redacted-reports-filed-only-after-confirmation.md)** (D5) — Debug traces and bug reports: redacted, filed only after confirmation. _accepted._
- **[0006](0006-bun-published-to-npm.md)** (D6) — Bun, published to npm, one-command install. _accepted, amended._
- **[0007](0007-mvp-sites-google-maps-facebook-reddit.md)** (D7) — MVP eval targets: Google Maps, Facebook, Reddit. _accepted, amended._
- **[0008](0008-full-read-write-with-self-cleaning-write-evals.md)** (D8) — Full read/write in the MVP; write evals post for real and clean up. _accepted._
- **[0009](0009-live-evals-on-main-accounts-at-human-pace.md)** (D9) — Live evals on the user's main accounts, at human pace. _accepted._
- **[0010](0010-browser-isolation.md)** — The driver uses its own browser, never the user's. _accepted, amended._
- **[0011](0011-writes-never-fall-back-after-a-possible-send.md)** — Writes never fall back after a possible send. _accepted._
- **[0012](0012-eval-status-keyed-by-manifest-hash.md)** — Tool status is keyed by manifest hash and decides what is served. _accepted._
- **[0013](0013-manifests-are-code-trust-before-serve.md)** — Manifests are code: trust before serve, a JS tripwire. _accepted._
- **[0014](0014-webmcp-is-discovery-only.md)** — WebMCP is discovery only, not a strategy kind. _accepted (a deferral)._
- **[0015](0015-tests-use-real-programs-not-mocks.md)** — Tests use real programs, not mocks. _accepted._
- **[0016](0016-login-import-from-a-signed-in-browser.md)** — A login can be imported from a browser the user is signed in to. _accepted._
- **[0017](0017-site-pushback-stops-the-call.md)** — Site pushback stops the call with RATE_LIMITED. _accepted._
- **[0018](0018-publish-only-through-trusted-publishing.md)** — Publish as @cuongtran001, only through npm trusted publishing. _accepted._
- **[0019](0019-each-site-is-its-own-site-package.md)** — Each site is its own site package; `mcp-anything <url>` scaffolds one. _accepted._
- **[0020](0020-commits-go-straight-to-main.md)** — Commits go straight to main. _accepted._
- **[0021](0021-one-manifest-schema-source.md)** — One manifest schema: zod is the source, JSON Schema is generated. _accepted._
- **[0022](0022-decisions-are-numbered-adrs.md)** — Decisions are numbered ADRs; SPEC keeps its D, § and M ids. _accepted._
- **[0023](0023-mcp-sdk-v2-and-protocol-2026-07-28.md)** — The MCP server uses SDK v2 and speaks protocol 2026-07-28 and the 2025 revisions. _accepted._
- **[0024](0024-http-serving-needs-oauth-and-the-users-approval.md)** — HTTP serving needs OAuth and the user's approval. _accepted, amended._
- **[0025](0025-login-links-resume-the-call.md)** — A login wall gives a login link, and the call carries on after it. _accepted, amended._
- **[0026](0026-request-strategies-read-html-and-the-probe-drafts-requests.md)** — A request strategy can read server-rendered HTML, and the probe drafts the request. _accepted._
- **[0027](0027-performance-is-gated.md)** — Performance is gated: an exact agent-browser command baseline, and timing against the base commit. _accepted, amended._
- **[0028](0028-ui-steps-find-elements-without-the-pages-language.md)** — UI steps find elements without the page's language: `builder_act` returns a CSS locator, and validation warns about text locators. _accepted._
- **[0029](0029-builder-act-checks-a-ref-against-its-snapshot-name.md)** — `builder_act` checks a snapshot ref against the name its snapshot gave it, and re-resolves or refuses. _accepted._
- **[0030](0030-locators-and-ref-checks-see-into-shadow-roots.md)** — Locators and ref checks see into shadow roots; a field inside one is located by its outermost host. _accepted._
- **[0031](0031-allowing-a-client-includes-the-site-login.md)** — Allowing a client includes the site login, and the approval code is only for servers others can reach. _accepted._
- **[0032](0032-site-packages-compile-to-one-executable.md)** — Bun 1.5, and a site package compiles to one executable. _accepted, amended._
- **[0033](0033-tools-run-on-their-own-chrome-driver.md)** — Tools run on mcp-anything's own Chrome driver; agent-browser is only for building. _accepted._

## Write a decision

Write one when a choice constrains later work and someone could reasonably have chosen otherwise: a public contract, a safety rule, a dependency, a process the owner set. Skip it for a bug fix or a refactor that changes no promise.

1. **Find the precedent first.** Search this index, [SPEC](../SPEC.md), [glossary](../glossary.md) and `git log --grep`. If an ADR already covers it, amend it with a new ADR instead of writing a rival one.
2. **Copy the shape below.** Take the next free number; the slug is the decision in a few words.
3. **Cite sources.** Every claim points at something a reader can open: a commit, a PR, a file, a test title, a SPEC section. A decision with no source is a proposal; put it under [Proposals](#proposals) instead.
4. **Link both ways.** The new ADR says `Amends` or `Supersedes` with a link; the old ADR's status line gets `Amended by` or `Superseded by` with a link. Do not rewrite the old decision's body.
5. **Update the index** above, and SPEC, AGENTS.md or the glossary where the decision changes what they say.

```md
# NNNN The decision, stated as a fact

Date: YYYY-MM-DD. Status: proposed | accepted | superseded.
Amends / Supersedes: [NNNN](NNNN-slug.md).

## Context
What forced a choice. Facts, not opinions.

## Decision
- What we do, one rule per line.

## Consequences
- What this makes easier, harder, or rules out.

## Sources
- Commit, PR, file, test title, SPEC section.
```

Statuses:

- **proposed** — written down, not yet agreed by the owner.
- **accepted** — in force. "accepted, amended" means a later ADR changed part of it; read both.
- **superseded** — replaced; the status line links the replacement.

## Open questions

Facts where the docs and the code disagree, or where no recorded decision exists. These are not decisions; each needs the owner's call, then an ADR or a doc fix.

- **SPEC status.** SPEC.md still says "Status: draft for approval", though 0.1.0 and 0.2.0 shipped from it. Is it the approved, living design?
- **What `degraded` means.** SPEC §9.3 defines it as a verified tool whose live call recently fell back. The eval runner also gives `degraded` when some but not all strategies pass an eval (`src/evals/runner.ts`, the `passed === strategies.length` line). Which one is intended?
- **Settings in SPEC but not in code.** `config.autoReeval` (§9.3) and `config.sites.<id>.headed` (§12) are described, but nothing in `src/` reads them (only the `config.json` path exists in `src/paths.ts`). Planned, or to be removed from SPEC?
- **`profile/<id>.json` file mode.** PR [#2](https://github.com/cuongtranba/mcp-anything/pull/2) listed it as written 0644 (the home dir is 0700). `src/auth/sessions.ts` still writes it with the default mode. A known gap, or accepted?
- **Site packages on npm.** README and GETTING-STARTED say to use `github:cuongtranba/mcp-<site>` "until the packages are on npm". When, and under which scope?
- **M5 dogfood notes.** PLAN M5 asks for a transcript of a host agent building the fixture manifest from the skill alone. PR #1 deferred it to M9; PR #2 records lessons but no transcript.
- **Compiled packages and the macOS keychain.** On the owner's Mac (2026-12-22) three compiled packages asked for the state key at every start, and the keychain entry listed only `bun` as allowed afterwards. Was it a one-time **Allow**, or does macOS not remember **Always Allow** for Bun's ad-hoc signed executables? macOS does remember an executable that is listed by hand, by its code hash, in both the entry's allowed applications and its partition list: the same three then started without a dialog. That needs the login password and must be redone for each build. Should `install` offer it, or should builds be signed with a stable identity? Until this is decided, the docs advise `bunx` for servers that start by themselves.

## Proposals

Ideas with no decision yet. Each becomes an ADR with status `proposed` only when someone wants to act on it.

- The deferred items in [SPEC §13](../SPEC.md#13-out-of-scope-for-the-mvp-planned-later): direct HTTP replay, page JS behind an egress allowlist, a manifest registry and signed manifests, scheduled re-evals, multi-account, a `webmcp` strategy ([0014](0014-webmcp-is-discovery-only.md)).
- A link check for `.md` files in CI. Not added: [contributing](../contributing.md#check-docs) has a manual check, and no doc tooling is wanted by default.
