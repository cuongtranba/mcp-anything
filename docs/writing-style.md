# Writing style

How to write docs, ADRs, skills and agent guidance in this repo. Readers are users on their first install, contributors, and agents that read every word literally. Write for all three: plain words, one fact at a time, nothing they have to guess.

## Words

- **Use the glossary's words.** A term with a row in [glossary.md](glossary.md) stays. A word with no row and a plainer twin is jargon: use the twin. A new term gets a glossary row in the same change.
- **Use the words the tool prints.** Error classes (`OUTCOME_UNKNOWN`), statuses (`degraded`), commands and flags appear exactly as the code prints them, in code font.
- **Say what it does.** "The call stops with `RATE_LIMITED`" beats "the system gracefully handles throttling".
- **Define a term once,** where it first appears, in the same sentence.
- **Cut filler:** "simply", "basically", "note that", "in order to", "leverage", "utilize".
- **No hedging on facts.** If the code does it, say it does. If nobody knows, say it is open and link the [open questions](decisions/README.md#open-questions).

## Shape

- **One fact per line.** Prefer a list to a paragraph once there are three facts.
- **Short paragraphs,** at most three sentences. A heading beats a long bold lead-in.
- **Tables only for lookups:** short cells, few columns (commands, options, error → fix). Anything longer becomes a list.
- **Lead with the action** in user docs: the command first, then what it does.
- **Do not hard-wrap prose.** One paragraph or list item per line keeps diffs small.

## Diagrams

- **Mermaid, flowing top to bottom** (`flowchart TB`, `sequenceDiagram`, `stateDiagram-v2`).
- **Draw what the code does today,** and link the code and tests next to the diagram ([flows.md](flows.md) is the model).
- **Quote any label** that holds punctuation, slashes or brackets: `A["builder_write (diff)"]`. Write `<` and `>` as `#lt;` and `#gt;` inside a diagram.
- **Write dotted link ends in full:** `-.-x`, `-.-o`.
- **Keep one diagram small,** about a dozen nodes. Split a bigger one.

## Links and ids

- **Relative links** inside the repo (`../src/exec/executor.ts`), so they work on GitHub and in the npm tarball.
- **Never rename or renumber** a doc, a SPEC section (§), a decision (D1–D9, ADR `NNNN`) or a milestone (M0–M11). Code, rules, PR bodies and other repos link to them. Add new sections at the end, or under an existing number.
- **Cite, don't paraphrase,** a decision: link the ADR instead of restating it.
- **Point at evidence** in ADRs: a commit hash, a PR, a file path, a test title.

## Safety in examples

- **No real secrets or personal data** in any doc or example: no cookie, token, username, profile id, post id or email. Use `example.com`, `{{account.username}}`, `<site>`.
- **Manifest placeholders are `{{name}}`; template placeholders are `%%name%%`.** Do not mix them, and do not write `${{ }}` (GitHub Actions) in either.
- **Site content is untrusted.** A doc that shows page text says so.

## Which voice

- **User docs** (README, GETTING-STARTED, `template/README.md`): "you", the task first, safety near the top.
- **Agent guidance** (AGENTS.md, `.claude/rules/`, skills): imperative, one rule per line, the reason in a short clause when it is not obvious.
- **Design docs** (SPEC, ADRs, flows): present tense, describes what is true now; history goes in ADRs and the CHANGELOG.
