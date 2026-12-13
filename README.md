# mcp-anything

Make your own MCP server for any website, including sites with no public API or none you can get, through **your own logged-in browser session**.

- Reddit no longer creates new API apps, Facebook removed personal-profile access from its API in 2018, and Google has no official Search or Maps MCP. mcp-anything reaches them the way you do: through the website.
- It drives the site with [agent-browser](https://github.com/vercel-labs/agent-browser), replays the site's own requests when they are stable, and falls back to driving the UI when they are not.
- Your own agent (Claude Code, Kanna, Cursor) does the thinking through mcp-anything's *builder* tools and skill. No LLM API key is needed.

> **Status:** pre-release, under construction. See [docs/SPEC.md](docs/SPEC.md) and [docs/PLAN.md](docs/PLAN.md).

## ⚠️ Read before use

Automating a website with your own account may break its terms of service (Meta, Google and Reddit all restrict automated access), and **can get your account restricted or banned**. mcp-anything is a personal, local tool. It acts as you at human speed, stops at the first security challenge, and never tries to bypass bot protection. You are responsible for how you use it.

Your cookies and tokens never leave your machine. The browser state is stored encrypted, with the key in your OS keychain.

## Requirements

- [Bun](https://bun.sh) ≥ 1.4
- [agent-browser](https://github.com/vercel-labs/agent-browser) ≥ 0.37 (`npm i -g agent-browser && agent-browser install`)

## Development

```sh
bun install
bun run check   # biome format + lint, tsc, bun test
```

## License

Apache-2.0
