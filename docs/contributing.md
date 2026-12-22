# Contributing

How to change mcp-anything and leave the docs true. The rules every agent follows are in [AGENTS.md](../AGENTS.md); this page is the longer how-to.

## Set up

```sh
bun install
npm i -g agent-browser   # ≥ 0.37, for the builder's probe; Chrome must be installed too
bun run check
```

- Set `MCPA_HOME` to a temp dir before running `bun src/cli.ts` by hand: the default `~/.mcp-anything` holds real logins.
- On headless Linux, set `MCPA_STATE_KEY` (64 hex characters).

## Before you change anything

1. **Fetch.** `git fetch origin`; work from the latest `main` ([0020](decisions/0020-commits-go-straight-to-main.md)).
2. **Find the precedent.** Search, in this order:
   - [decisions/](decisions/README.md) — was this already decided?
   - [SPEC](SPEC.md) — what is the designed behaviour?
   - [flows](flows.md) — which code and tests own the flow?
   - `git log --grep <word>` and PRs [#1–#4](https://github.com/cuongtranba/mcp-anything/pulls?q=is%3Apr) — why was it done this way?
   - [`skill/SKILL.md`](../skill/SKILL.md) "Lessons from real sites" — what live sites taught us.
3. **Read the code** you will change, and the test that covers it.
4. **Check the invariants** in [AGENTS.md](../AGENTS.md#invariants-do-not-break). A change that breaks one needs an ADR and the owner's OK first.

## Capture a decision

Write an ADR when a choice constrains later work and could have gone another way: a public contract (manifest, `runSite`, CLI flags), a safety rule, a new dependency, a process. Follow [decisions/README.md](decisions/README.md#write-a-decision):

- Next free number, sources cited, links both ways for amends or supersedes.
- Unsure, or no evidence yet? Add it to **Open questions** or **Proposals** in the decisions README, not as an accepted ADR.
- A changed decision never edits the old ADR's body; it adds a status line that points forward.

## Update docs with the change

Same commit, every time the change touches what a reader sees:

| Change | Update |
| --- | --- |
| Behaviour or design | [SPEC](SPEC.md), [flows](flows.md) if a flow moved |
| A decision | a new ADR, the [index](decisions/README.md) |
| A new term | [glossary](glossary.md) |
| Anything user-visible | [CHANGELOG](../CHANGELOG.md) |
| Commands or flows | [README](../README.md), [GETTING-STARTED](GETTING-STARTED.md) |
| How agents build sites | [`skill/SKILL.md`](../skill/SKILL.md), [`template/AGENTS.md`](../template/AGENTS.md) |
| Repo rules for agents | [AGENTS.md](../AGENTS.md), `.claude/rules/` |
| Manifest schema | `bun run schema`, SPEC §4, the skill's "Manifest shape" |
| A new template file | `scripts/smoke-pack.ts` file list |

Skip docs for a refactor or test change that no reader can see. Remove guidance the change made stale; do not leave two versions.

In Claude Code, a Stop hook ([`scripts/docs-sync-hook.ts`](../scripts/docs-sync-hook.ts), wired in `.claude/settings.json`) checks this table before the agent ends its turn. It compares the working tree and unpushed commits with the upstream branch and, when code changed without its docs, sends the agent back once with the list. The agent then updates the docs or says why no reader can see the change. Change the hook's rules when you change this table.

## Check your change

```sh
bun run check     # Biome, tsc, all tests; read the exit code
bun run smoke     # template/, package files, cli or scaffold changed
bun run schema && git diff --exit-code schema   # schema changed
bun run bench     # src/ changed: browser commands per call must match bench/baseline.json
bun run bench:ab origin/main   # timing against main on this machine (CI's perf job)
```

- Never pipe `bun run check` through `tail` or `head` before deciding: that hides the exit code.
- A test that fails only in the full suite: rerun that file alone, then the full suite on `HEAD` in a temporary worktree, before blaming the change.
- The [`verify-change`](../.claude/skills/verify-change/SKILL.md) skill runs these and reports.

### Performance

CI's `perf` job fails a push or pull request when a call sends a different number of browser commands than [`bench/baseline.json`](../bench/baseline.json) holds, or when a scenario got slower than the base commit on the same runner (median over 1.25× and more than 5 ms) ([0027](decisions/0027-performance-is-gated.md)).

- A count changed on purpose, fewer or more: `bun run bench:update`, commit the baseline, and say in the commit why the count changed.
- A timing failure: rerun `bun run bench:ab <base>` locally. A real slowdown is fixed, not waved through; the step summary of the job shows the table.
- A new scenario goes in `bench/run.ts`, then `bench:update`.
- A change to how the builder or the engine finds elements: run `bun run bench:locators` for HEAD and with `--src` for the base checkout, and put both tables in the commit or PR. It gates nothing; it shows lookup cost per locator kind, locale replay, and what a snapshot ref clicks after the page re-rendered ([0029](decisions/0029-builder-act-checks-a-ref-against-its-snapshot-name.md)).

### Check docs

Biome does not read Markdown. After a docs change:

- **Links:** every relative link resolves. List them with `rg -o '\]\(([^)#]+)' -r '$1' -g '*.md' .` and open any that changed.
- **Anchors:** a link to `#section` matches a heading on that page; renaming a heading breaks it.
- **Diagrams:** each Mermaid block renders in GitHub's preview.
- **Ids:** no renamed doc, § number, ADR number or milestone id.
- **Secrets:** no cookie, token, username or id in any example.

## Commit

- One change per commit, a conventional prefix (`feat:`, `fix:`, `docs:`, `test:`, `chore:`), the summary says what changed for a reader.
- Say in the body how you validated it, with the real pass/fail counts.
- Releases: [`.claude/skills/release/SKILL.md`](../.claude/skills/release/SKILL.md); tagging needs the owner's OK.

## Words and style

Write with the [glossary](glossary.md) and the [writing style](writing-style.md).
