# 0026 A request strategy can read server-rendered HTML, and the probe drafts the request

Date: 2026-12-14. Status: accepted.
Amends: [0003](0003-hybrid-execution-request-then-ui.md) (what a request strategy can read, and how the builder gets to one).

## Context

[0003](0003-hybrid-execution-request-then-ui.md) puts `request` first and `ui` as the fallback. In practice the site packages built in M9 drive the UI almost everywhere: 9 of their 11 tools are UI-only, and no read tool has a request strategy (mcp-reddit: 4 of 6; mcp-facebook: 3 of 3; mcp-google-maps: 2 of 2, from each `manifest.json` on 2026-12-14). UI reads are slow: Reddit's `search_posts` opens the page, waits, waits 1.5 s more and scrolls at 1.2 s a step.

Reading the probe and catalogue code showed why the agent rarely reached a replayable request:

- A request strategy could read only JSON or text (`ResponseSpec`), and `select` reads only JSON. Sites that render results on the server have no JSON to select from, though the catalogue listed those responses as `kind: "html"`.
- The catalogue matched token values only against cookies and meta tags. Tokens kept in inline script state (Facebook's `fb_dtsg`) showed up as volatile, which the skill calls a warning sign for replay.
- Nothing linked a request field to the earlier response it came from (the id of a search result), nothing named the data requests dropped for being on another origin, and the agent built every request strategy by hand and tested volatile fields one by one, although SPEC §7.2 asks for an omission test.

## Decision

- A request strategy's `response.format` may be `html`. It then needs `extract.js`, a page script that gets the response parsed with `DOMParser` as `doc` and the input as `params`, and returns JSON; `select` may shape that result. It runs in the same in-page call as the fetch. The parsed document's scripts never run, and its base URL is the response URL. The JS tripwire applies to it as to every page script.
- The catalogue suggests a token for a field whose value it finds in a cookie, a meta tag, or the HTML of a page the probe loaded (a `regex` token whose prefix is the stable text before the value). The prefix must pass the same secret and personal-data checks as anything else the catalogue writes.
- The catalogue links a field to the latest earlier response that carried its value (`from: {endpoint, path}`, as a `select` path), and lists data requests to other origins (`otherOrigins`), which it still leaves out.
- `builder_endpoint` returns a **draft request**: a request strategy with inputs and tokens as placeholders, safe constants kept literal, and volatile, secret or personal values left out, each with a note. Literals pass the same checks as the catalogue's other output.
- `builder_try_request` takes `tryWithout`: for reads, it sends the request once more per listed field, without it, reports which fields are needed, and returns `minimalRequest`. A challenge or pushback stops it, as it stops a tool call. Writes are never sent again for this.

## Consequences

- Server-rendered reads can be one in-page fetch instead of a page load, waits and scrolling. The UI strategy stays as the fallback.
- The manifest contract grows by an optional field and a format value; existing manifests stay valid. Token values still never enter a manifest: a draft carries the token's source, not its value.
- A `regex` token reads the page the session is on, and the start page if that fails; a token found only on some other page will not resolve, and the replay verdict shows it.
- `tryWithout` costs one request per field, paced by the site's limits.
- Direct HTTP from Bun stays out of scope (SPEC §13): the time goes into UI steps, not into the in-page fetch.

## Sources

- [`src/manifest/schema.ts`](../../src/manifest/schema.ts) (`StrategyResponseSpec`, `RequestStrategy.extract`), [`src/exec/page-fetch.ts`](../../src/exec/page-fetch.ts), [`src/exec/request.ts`](../../src/exec/request.ts), [`src/manifest/validate.ts`](../../src/manifest/validate.ts)
- [`src/probe/catalog.ts`](../../src/probe/catalog.ts) (`regexFor`, `findLeaf`, `draftRequest`, `otherOrigins`), [`src/probe/probes.ts`](../../src/probe/probes.ts), [`src/server/builder.ts`](../../src/server/builder.ts) (`withoutField`)
- [`test/builder.e2e.test.ts`](../../test/builder.e2e.test.ts): "a server-rendered results page replays as a request, read by extract from the response"; "an id the page took from an earlier response is linked to that response"; "a token kept in an inline script becomes a regex token, and the draft request replays"; "data requests to another origin are named, so the agent can add that origin"
- [`test/manifest.test.ts`](../../test/manifest.test.ts): "rejects an html response without extract, and an extract that fetches"
- [SPEC §4](../SPEC.md#4-manifest-schema-v1), [§6](../SPEC.md#6-probe-and-capture), [§7](../SPEC.md#7-request-versus-ui-rules)
