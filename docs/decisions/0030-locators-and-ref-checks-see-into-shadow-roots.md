# 0030 Locators and ref checks see into shadow roots

Date: 2026-12-15. Status: accepted. Amends [0028](0028-ui-steps-find-elements-without-the-pages-language.md) and [0029](0029-builder-act-checks-a-ref-against-its-snapshot-name.md).

## Context

Reddit builds its post composer from web components. The title field is a `<textarea aria-label="Title">` inside the open shadow root of `<post-composer-title name="title">`. agent-browser's snapshot names it `textbox "Title"`, and its refs, boxes and `find role` reach into shadow roots.

The page script behind [0028](0028-ui-steps-find-elements-without-the-pages-language.md) and [0029](0029-builder-act-checks-a-ref-against-its-snapshot-name.md) did not. It used `document.elementsFromPoint` and `document.querySelectorAll`, which stop at a shadow host. Probing Reddit with 0.5.1 on 2026-12-15, `builder_act` on the title's ref found the host, saw no name "Title" on it, found no element named "Title" in the document, and refused with `INPUT_INVALID`: "no element named "Title" is on the page any more". The field was still there.

On the same page, agent-browser 0.37.0 found no element for `textarea[name='title']`, `post-composer-title textarea`, `post-composer-title >>> textarea` or `pierce/textarea[name='title']`: its CSS targets do not pierce shadow roots. `post-composer-title[name='title']` matched, a `fill` on it put the text into the inner textarea (the host delegates focus), and a click on `r-post-form-submit-button#submit-post-button` lands on its inner button, whose box is the host's.

## Decision

- The locator script hit-tests into open shadow roots (innermost element first), resolves `aria-labelledby` in the element's own root, and searches every open shadow root when it counts elements with the snapshot's name.
- The CSS `locator` for an element inside a shadow root names its outermost shadow host, built from the host's attributes by the rules of 0028.

## Consequences

- A ref to a field inside a shadow root acts on that field, and `builder_act` returns the host's locator (`post-composer-title[name='title']` on Reddit). Before, the act was refused.
- A host can hold more than one field, so its locator reaches only the one that takes focus or sits at the host's centre. The agent checks the locator with `builder_try_ui`; closed shadow roots stay invisible to the script, as before.
- The search through shadow roots runs only when the element at the ref's box lost its name, so a successful act sends the same agent-browser commands as before.

## Sources

- [`src/probe/probes.ts`](../../src/probe/probes.ts) (`LOCATOR_JS`), [`test/fixture-site/server.ts`](../../test/fixture-site/server.ts) (the `note-box` on `GET /products`)
- [`test/builder.e2e.test.ts`](../../test/builder.e2e.test.ts): "a ref to a field inside a shadow root fills that field, located by its host" (fails at f44e151 with the same `INPUT_INVALID` as Reddit)
- [SPEC §5](../SPEC.md#5-mcp-tools), [0028](0028-ui-steps-find-elements-without-the-pages-language.md), [0029](0029-builder-act-checks-a-ref-against-its-snapshot-name.md)
