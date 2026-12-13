# 0022 Decisions are numbered ADRs; SPEC keeps its D, § and M ids

Date: 2026-12-13. Status: accepted.

## Context

Decisions lived in three places: the D1–D9 table in SPEC §1, notes in PR bodies, and rules in AGENTS.md. A changed decision was edited in place (D2 in `c3012a7`), so its history was only in git. Code and docs link to SPEC sections (`§10.2`) and to `docs/SPEC.md`, `docs/PLAN.md`, `docs/GETTING-STARTED.md`.

## Decision

- One file per decision in `docs/decisions/`, numbered `NNNN-slug.md`, never renumbered.
- Each has a date, a status, context, decision, consequences and sources.
- A decision changes only by a new ADR that names the old one (amends or supersedes); the old ADR gets a status line pointing forward.
- D1–D9 are ADRs 0001–0009; SPEC §1 keeps the D ids and links to them.
- SPEC § numbers, PLAN milestone ids (M0–M11) and the paths of existing docs stay as they are.
- Open questions and proposals go in the decisions README, apart from decisions.

## Sources

- The owner's request for this reorganization (2026-12-13), modelled on [lagz0ne/tinkered docs](https://github.com/lagz0ne/tinkered/tree/main/docs)
- Inbound links: `src/debug/*.ts` (§10.2, §10.4), `.claude/rules/*.md` (§4, §14.2), README, `llms.txt`, PR bodies #1–#3
