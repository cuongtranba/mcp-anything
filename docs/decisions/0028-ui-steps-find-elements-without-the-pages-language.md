# 0028 UI steps find elements without the page's language

Date: 2026-12-14. Status: accepted; amended by [0030](0030-locators-and-ref-checks-see-into-shadow-roots.md).

## Context

A site shows its UI in the account's language, which follows the user's settings and location. The accessible names, labels, placeholders and text that `role`+`name`, `label`, `placeholder` and `text` locators match are in that language. A UI step built on one account finds nothing on an account that sees the site in another language.

- The VnExpress probe of 2026-12-14 drove search with `{"role":"button","name":"Tìm kiếm"}` and `{"role":"textbox","name":"Tìm kiếm"}`, the names in the page's snapshot.
- mcp-reddit's `create_post` and `comment` find their fields and buttons by English names ("Title", "Post body text field", "Post", "Join the conversation"), from its `manifest.json` on 2026-12-14.
- [skill/SKILL.md](../../skill/SKILL.md) "Localized UI" already told agents to prefer structure, `testid` and `css`, but `builder_act` suggested `role`+`name` first, its snapshot shows only names, and nothing gave the agent a selector for the element it used.

## Decision

- `builder_act` returns, for `click`, `fill` and `type`, a `locator`: a unique CSS selector for the element, taken before the action. It is built only from attributes that do not change with the language (test ids, `id`, `name`, `type`, `role`, `for`, `autocomplete`, a form's `action`, classes without digits), never from `aria-label`, `title`, `placeholder`, `alt` or text. Values with `:` or three digits are left out, since generated ids and hashed classes change per build and may carry account ids. When no attribute is unique, it is a path under the nearest stable ancestor, marked `positional: true`.
- A `role`, `label`, `placeholder` or `text` target finds its element through the one ref of the last snapshot whose name matches, and that ref's box in the page. When the match is not unique, no locator is returned.
- `validateManifest` returns `warnings` beside `issues`. A UI step whose locator or `wait`/`assert` text has words outside `{{placeholders}}` gets a `language` warning. Warnings never block `builder_write`, so existing manifests stay valid.
- The engine still runs every locator kind. Names and text remain for exploring and for sites with no other handle.

## Consequences

- An agent that follows the skill writes UI steps that work for every language the site ships, without matching each translation.
- A positional selector breaks when the layout changes. The flag tells the agent to prefer an `extract.js` that finds the element by structure for that step.
- Elements inside a shadow root, or covered by another element at their centre, get no locator; the agent writes the selector by hand.
- Each targeted `builder_act` runs two or three more agent-browser commands (box, page script, and a scroll when the element is off screen). Tool calls are unchanged, so the performance baseline ([0027](0027-performance-is-gated.md)) is unchanged.

## Sources

- [`src/probe/probes.ts`](../../src/probe/probes.ts) (`locatorFor`, `LOCATOR_JS`), [`src/manifest/validate.ts`](../../src/manifest/validate.ts) (`languageCheck`), [`src/server/builder.ts`](../../src/server/builder.ts)
- [`test/builder.e2e.test.ts`](../../test/builder.e2e.test.ts): "builder_act returns a CSS locator without the element's text that drives the same element"
- [`test/manifest.test.ts`](../../test/manifest.test.ts): "warns about, without rejecting, UI steps that find an element by text in the page's language"
- [SPEC §4](../SPEC.md#4-manifest-schema-v1), [§5](../SPEC.md#5-mcp-tools)
