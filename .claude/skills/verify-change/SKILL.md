---
name: verify-change
description: Run mcp-anything's gates on the current tree and report the real results before a commit, a push or a claim that work is done. Use when finishing a change, before committing, or when asked whether the repo is green.
---

# Verify a change

1. `git status --short` and `git diff --stat`: the diff holds only intended changes; no debug code, no `.only`/`.skip`.
2. If `src/manifest/schema.ts` changed: `bun run schema`, then `git diff --exit-code schema` must be clean after committing the regenerated file.
3. `bun run check` (Biome, tsc, the full test suite; needs agent-browser ≥ 0.37). Read the exit code itself; never pipe it through `tail` before deciding.
4. If `template/`, `package.json` `files`, `src/cli.ts` or `src/scaffold.ts` changed: `bun run smoke`.
5. If a test fails only in the full run, rerun that file alone and the full suite on `HEAD` in a temporary worktree before concluding anything; full-suite-only failures are usually real interactions.
6. Report: the commands run, pass/fail counts copied from the output, and anything skipped or failing. Don't call the change done unless every gate passed on this tree.
7. Docs: SPEC, CHANGELOG, README, GETTING-STARTED, `skill/SKILL.md` and `template/AGENTS.md` are updated when user-visible behaviour changed.
