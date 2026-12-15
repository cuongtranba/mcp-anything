# 0029 builder_act checks a snapshot ref against the name its snapshot gave it

Date: 2026-12-14. Status: accepted; amended by [0030](0030-locators-and-ref-checks-see-into-shadow-roots.md).

## Context

The builder agent explores with snapshot refs (`@e3`) and gets back the language-neutral CSS locator of [0028](0028-ui-steps-find-elements-without-the-pages-language.md) for the UI steps. A ref lives only until the next snapshot, and the page can change in between. agent-browser 0.37 keeps a ref on its DOM node while that node exists, and falls back to the ref's role and name when the node is gone.

Measured on the fixture's `/products` page (`bun run bench:locators`, 2026-12-14, macOS arm64, Bun 1.4.2, agent-browser 0.37.0, 5 rounds per scenario), `builder_act` clicking the ref of "Buy 1" after the list re-rendered, with the engine at ff05db5:

| Re-render | Outcome |
| --- | --- |
| none, clone (new nodes, same markup), reorder (new nodes), the page reloading itself | 5/5 correct |
| rotate: the list reuses its nodes for other items, as virtualized lists do | **5/5 wrong item** |
| shift: reused nodes, the item left the list | **5/5 wrong item** |
| remove: the item's node is gone | 5/5 error |
| rotate, every button named "Buy" | 5/5 wrong item |

agent-browser checks actionability before a click (a covered element is refused for a CSS, ref or `find` target), but not that a ref's node still shows what the snapshot showed. A wrong click while probing can be a write on the user's account.

The same bench shows why the probe should not re-resolve every ref through agent-browser's accessible-name lookup: on 3000 items, `find role … --name` takes 154–157 ms p50 per command, against 2.8–3.9 ms for CSS, a ref or text.

## Decision

- Before `click`, `fill` or `type` on a ref, `builder_act` checks, in the page script that already builds the CSS locator, that the element at the ref still has the name the last snapshot gave it. The script compares that name with the sources an accessible name comes from: `aria-label`, `aria-labelledby`, labels, placeholder, `title`, `alt`, a button's value, and text. Comparison is whitespace-normalised and case-insensitive.
- When the name is gone from the element and exactly one interactive element on the page has it, the action goes to `find role <role> --name <name> --exact`, and `locator` is that element's CSS. When none or several have it, `builder_act` fails with `INPUT_INVALID` before acting and asks for a new snapshot.
- A ref with an empty name, or one whose element the script cannot find at its box, acts as before. Actionability stays with agent-browser.
- `bun run bench:locators` stays as a report-only benchmark: lookup cost per locator kind, locale replay of recorded targets, and ref outcomes after re-renders, for HEAD or another checkout (`--src`).

## Consequences

- With the change, the same bench gives rotate 5/5 correct and shift 5/5 refused (31 ms, 2 commands, nothing clicked). The other scenarios are unchanged, and a successful act still sends 8 agent-browser commands.
- Same-name items in a list that reuses nodes are still indistinguishable: "rotate, every button named Buy" stays 5/5 wrong. Telling them apart needs an identity the snapshot does not carry, such as the item's attributes.
- The name check approximates Chrome's accessible name. On 13 element types (icon buttons, images, labels, `aria-labelledby`, placeholders, `contenteditable` textboxes, long links) it found every name agent-browser reported. A miss sends the action through agent-browser's own name lookup, which is slower on large pages but not wrong.
- Measured and deferred: the builder returns at most 8000 characters of snapshot, which on 3000 items shows 273 of 3002 refs. Scoping the snapshot (`-s`) shortens the text but not the 170 ms it takes, so a snapshot filter like playwright-mcp's `browser_find` is the next candidate. Runtime strictness for duplicate matches (`find` and CSS click the first) would change how existing manifests behave. Event-driven settling (each act waits for a 500 ms network-idle window, most of its 740 ms), code-mode batching and vision were not needed for these findings.

## Sources

- [`src/probe/probes.ts`](../../src/probe/probes.ts) (`inspect`, `LOCATOR_JS`), [`bench/locators.ts`](../../bench/locators.ts), [`test/fixture-site/server.ts`](../../test/fixture-site/server.ts) (`GET /products`)
- [`test/builder.e2e.test.ts`](../../test/builder.e2e.test.ts): "a ref whose node the page reused for another item clicks the item the snapshot named"; "a ref whose item left the page fails without clicking another item"
- [Playwright actionability](https://playwright.dev/docs/actionability) and [locators](https://playwright.dev/docs/locators) (locators re-resolve on every action and are strict); [playwright-mcp](https://github.com/microsoft/playwright-mcp) (`browser_find`, snapshot `target`)
- [SPEC §5](../SPEC.md#5-mcp-tools), [0028](0028-ui-steps-find-elements-without-the-pages-language.md)
