# mcp-anything

Make your own MCP server for any website, including sites with no public API or none you can get, through **your own logged-in browser session**.

- Reddit no longer creates new API apps, Facebook removed personal-profile access from its API in 2018, and Google has no official Search or Maps MCP. mcp-anything reaches them the way you do: through the website.
- It drives the site with [agent-browser](https://github.com/vercel-labs/agent-browser), replays the site's own requests when they are stable, and falls back to driving the UI when they are not.
- Your own agent (Claude Code, Kanna, Cursor) does the thinking through mcp-anything's *builder* tools and skill. No LLM API key is needed.

> **Status:** 0.1.0, early. Bundled sites: Reddit, Google Maps (read-only) and Facebook. See [CHANGELOG.md](CHANGELOG.md), [docs/SPEC.md](docs/SPEC.md) and [docs/PLAN.md](docs/PLAN.md).

## ⚠️ Read before use

Automating a website with your own account may break its terms of service (Meta, Google and Reddit all restrict automated access), and **can get your account restricted or banned**. mcp-anything is a personal, local tool. It acts as you at human speed, stops at the first security challenge, and never tries to bypass bot protection. You are responsible for how you use it.

Your cookies and tokens never leave your machine. The browser state is stored encrypted, with the key in your OS keychain.

## Requirements

- [Bun](https://bun.sh) ≥ 1.4
- [agent-browser](https://github.com/vercel-labs/agent-browser) ≥ 0.37 (`npm i -g agent-browser && agent-browser install`)

## Install

```sh
bunx @cuongtran001/mcp-anything install --client claude-code --skill   # or claude-desktop, cursor, print
bunx @cuongtran001/mcp-anything doctor
```

`install` adds one `mcp-anything` entry to the client's MCP config (`bunx @cuongtran001/mcp-anything serve`), backs up a JSON config before it changes it, and leaves every other entry alone. `--skill` also copies the builder skill to `~/.claude/skills/mcp-anything/`.

## Use

```sh
mcp-anything login reddit        # log in once in a browser window; the session is saved encrypted
mcp-anything sites               # sites, login state and tool status
mcp-anything eval reddit         # prove the tools work (read evals; --writes also posts and cleans up)
```

To add a site, ask your agent to build it: the `build-site` prompt (or the skill) walks it through probing the site, writing a manifest and proving each tool with evals. User-built manifests are served once they are trusted (`mcp-anything trust <site>`) and their tools pass evals.

| Command | What it does |
| --- | --- |
| `serve [--all] [--no-builder] [--debug]` | The MCP server (stdio). `--debug` writes redacted traces to `~/.mcp-anything/traces`. |
| `install --client …` / `doctor` | Set up a client / check agent-browser, Chrome, the keychain and saved state. |
| `login` / `logout <site>` | Save or delete a site's encrypted session. |
| `trust <site>` | Review a user manifest's origins, write tools and page scripts, then trust it. |
| `eval <site> [--tools a,b] [--writes] [--drift]` | Run evals and update tool status. |
| `report [<id>] [--dry-run]` | Preview a redacted bug report for a failed call and file it only after you answer `y`. |

### Bug reports

A failed call returns a `reportId`. `mcpa_report` (or `mcp-anything report <id>`) shows the exact redacted text first. Cookies, tokens, personal data and response bodies are removed, and a report that still contains a live cookie or token value is blocked. Nothing is filed until you confirm. Filing uses `gh` when it is logged in, or opens a prefilled GitHub issue page.

## Development

```sh
bun install
bun run check   # biome format + lint, tsc, bun test
```

The repo ships the [agent-browser skill](https://skills.sh/vercel-labs/agent-browser) for Claude Code in `.claude/skills/agent-browser/`, pinned in `skills-lock.json`. Update it with `npx skills update agent-browser -p`.

### Releasing

Releases are published to npm by [`.github/workflows/release.yml`](.github/workflows/release.yml) through npm trusted publishing, so no npm token exists. Set `version` in `package.json`, add a `CHANGELOG.md` entry, merge to `main`, then push a matching tag:

```sh
git tag v0.1.1 && git push origin v0.1.1
```

The workflow checks that the tag matches the version, runs `bun run check` and the pack smoke test, then runs `npm publish`, which adds a provenance statement.

## License

Apache-2.0
