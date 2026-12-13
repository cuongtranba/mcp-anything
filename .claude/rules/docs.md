---
paths:
  - "docs/**"
  - "README.md"
  - "AGENTS.md"
  - "CHANGELOG.md"
  - "llms.txt"
---

# Docs and decisions

- Index: `docs/README.md`. Add a new doc there and in `llms.txt`.
- Never rename `docs/SPEC.md`, `docs/PLAN.md` or `docs/GETTING-STARTED.md`, and never renumber a § section, D1–D9, an ADR or a milestone: code, rules, PRs and other repos link to them.
- `docs/decisions/` is append-only. A changed decision is a new ADR that amends or supersedes the old one; the old one only gets a status line pointing forward. Update the index in `docs/decisions/README.md`.
- Every ADR cites sources (commit, PR, file, test title, SPEC section). No evidence means it goes under Open questions or Proposals, not as an accepted ADR.
- `docs/flows.md` draws what the code does today; change a diagram in the same commit as the flow, and keep its code and test links true.
- Words come from `docs/glossary.md`; style from `docs/writing-style.md`. Mermaid flows top to bottom; quote labels with punctuation.
- No secret or personal value in any example. Manifest placeholders are `{{x}}`, template placeholders `%%x%%`.
- Before committing, check relative links, anchors and Mermaid as in `docs/contributing.md` "Check docs".
