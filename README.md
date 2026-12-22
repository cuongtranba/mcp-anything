# mcp-anything

Turn any website into **your own MCP server**, including sites with no public API or none you can get, through **your own logged-in browser session**.

```sh
bunx @cuongtran001/mcp-anything https://web.com
```

That one command creates a **site package** for the site (`./mcp-web-com`) and opens your agent (Claude Code or Codex) in it. Your agent probes the site with mcp-anything's builder tools, writes the site's manifest and proves each tool with evals. The result is a small repo that anyone can install as its own MCP server: `bunx mcp-web-com install --client claude-code`.

- Reddit no longer creates new API apps, Facebook removed personal-profile access from its API in 2018, and Google has no official Search or Maps MCP. mcp-anything reaches sites like these the way you do: through the website.
- It runs the site in your installed Chrome, on a separate empty profile, replays the site's own requests when they are stable, and falls back to driving the UI when they are not.
- Your own agent does the thinking through mcp-anything's *builder* tools and skill. No LLM API key is needed.

> **New here?** Follow [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md): install, use a ready-made site, or build your own, with troubleshooting.

> **Status:** 0.2.0, early. See [CHANGELOG.md](CHANGELOG.md), [docs/SPEC.md](docs/SPEC.md) and [docs/PLAN.md](docs/PLAN.md).

## Documentation

All docs are indexed in [docs/README.md](docs/README.md).

- **Use it:** [Getting started](docs/GETTING-STARTED.md), then the commands below.
- **Build a site:** run `mcp-anything <url>`; your agent follows the [builder skill](skill/SKILL.md).
- **Contribute:** [Contributing](docs/contributing.md), the [design (SPEC)](docs/SPEC.md), [lifecycle flows](docs/flows.md), [decisions](docs/decisions/README.md) and the [glossary](docs/glossary.md).
- **Agents working on this repo:** start at [AGENTS.md](AGENTS.md).

## ⚠️ Read before use

Automating a website with your own account may break its terms of service (Meta, Google and Reddit all restrict automated access), and **can get your account restricted or banned**. mcp-anything is a personal, local tool. It acts as you at human speed, stops at the first security challenge, and never tries to bypass bot protection. You are responsible for how you use it.

Your cookies and tokens never leave your machine. The browser state is stored encrypted, with the key in your OS keychain.

## Requirements

- [Bun](https://bun.sh) ≥ 1.5
- Google Chrome, or another Chromium-based browser (`MCPA_CHROME_BIN` names one it does not find)
- Only to build or repair a site: [agent-browser](https://github.com/vercel-labs/agent-browser) ≥ 0.37 (`npm i -g agent-browser`)

## Site packages

mcp-anything is the engine, the CLI and the builder. Each site lives in its own repo, a **site package**: one `manifest.json` plus a one-line command that runs mcp-anything for that site.

| Package | Site | Tools |
| --- | --- | --- |
| [mcp-reddit](https://github.com/cuongtranba/mcp-reddit) | Reddit | search, read posts, post, comment, delete |
| [mcp-facebook](https://github.com/cuongtranba/mcp-facebook) | Facebook (your profile) | list your posts, post (Only me), delete |
| [mcp-google-maps](https://github.com/cuongtranba/mcp-google-maps) | Google Maps | search places, read a place (read-only, no login) |

Using a site package (until the packages are on npm, use `github:cuongtranba/mcp-<site>` in place of `<package>`, and add the server by hand: `claude mcp add mcp-<site> -- bunx github:cuongtranba/mcp-<site> serve`):

```sh
bunx <package> install --client claude-code   # or claude-desktop, cursor, print: adds the package as its own MCP server
bunx <package> login                          # log in once; --from dia|chrome reuses a browser you are signed in to
bunx <package> eval                           # prove the tools work on your account (--writes also posts and cleans up)
```

## Build one for a new site

```sh
bunx @cuongtran001/mcp-anything https://web.com [--goals "search posts, read a post"] [--agent claude|codex|none]
```

| Option | Default |
| --- | --- |
| `--id <site>` | from the host: `web-com` |
| `--name <package>` | `mcp-<site>` |
| `--dir <dir>` | `./mcp-<site>` |
| `--agent claude\|codex\|none` | Claude Code if installed, else Codex, else none (prints the task to give your agent) |
| `--no-install` | runs `bun install` in the new package |

The package holds `AGENTS.md` (how to work in it), the builder skill, a `.mcp.json` that runs the package's server with the builder tools, a manifest test, CI and a release workflow. Inside it, `bun bin/serve.ts login|eval|sites|serve` work on that one site, and `bun run compile` builds `dist/<bin>`: the finished server as one executable that runs without Bun.

## Without a package

`mcp-anything serve` still serves manifests kept in `~/.mcp-anything/sites/<id>/`, which is where the builder writes when it runs outside a site package (the `build-site` prompt or the skill, installed with `install --skill`).

```sh
bunx @cuongtran001/mcp-anything install --client claude-code --skill
bunx @cuongtran001/mcp-anything doctor
```

| Command | What it does |
| --- | --- |
| `<url> [options]` | Create a site package for a website and open your agent in it (above). |
| `serve [--all] [--no-builder] [--debug]` | The MCP server (stdio). `--debug` writes redacted traces to `~/.mcp-anything/traces`. |
| `serve --http [--port 7331] [--host …] [--public-url https://…] [--login-view window\|stream]` | The same server over MCP Streamable HTTP at `/mcp`, with OAuth: each client signs in, and you allow it in the browser. Login links show the login page live in the browser when the server runs elsewhere (`stream`). |
| `clients [revoke <id>\|all]` | List the HTTP clients you approved, or revoke their access. |
| `install --client …` / `doctor` | Set up a client / check Chrome, agent-browser, the keychain and saved state. |
| `login` / `logout <site>` | Save or delete a site's encrypted session. |
| `trust <site>` | Review a user manifest's origins, write tools and page scripts, then trust it. |
| `eval <site> [--tools a,b] [--writes] [--drift]` | Run evals and update tool status. |
| `report [<id>] [--dry-run]` | Preview a redacted bug report for a failed call and file it only after you answer `y`. |

A site package's command takes the same subcommands without the site argument, and has no `trust` (its manifest ships with it).

### Over HTTP

`serve --http` speaks MCP 2026-07-28 (stateless, with `subscriptions/listen` for tool list changes) and the 2025 revisions (sessions, a GET event stream, resumable SSE). It listens on `127.0.0.1:7331`, refuses other hosts and browser origins, and accepts only OAuth tokens it issued itself:

```sh
bunx @cuongtran001/mcp-anything serve --http
# mcp-anything is serving MCP over HTTP at http://127.0.0.1:7331/mcp
claude mcp add --transport http mcp-anything http://127.0.0.1:7331/mcp
```

When the client connects, your browser opens a consent page: check the client and the access it asks for (`read` for read-only tools, `write` for tools that act for you), and press Allow. A site package then opens the site's login page in a browser window, unless you are already logged in, and returns to the client when you are done. A server that others can reach (`--public-url`) or that streams its login page also asks for the approval code it printed. Tokens are stored only as hashes; `clients revoke all` ends every client's access. Details: [SPEC §15](docs/SPEC.md#15-http-transport-and-authorization).

### Bug reports

A failed call returns a `reportId`. `mcpa_report` (or `report <id>`) shows the exact redacted text first. Cookies, tokens, personal data and response bodies are removed, and a report that still contains a live cookie or token value is blocked. Nothing is filed until you confirm. Filing uses `gh` when it is logged in, or opens a prefilled GitHub issue page.

## Development

See [docs/contributing.md](docs/contributing.md) for the full workflow: finding precedent, recording decisions, which docs to update, and checks.

```sh
bun install
bun run check   # biome format + lint, tsc, bun test
bun run smoke   # pack the package, serve it with bunx, and scaffold a site package from the tarball
```

`template/` is what `mcp-anything <url>` copies (files named `_x` become `.x`, and `%%name%%` placeholders are filled in). The repo ships the [agent-browser skill](https://skills.sh/vercel-labs/agent-browser) for Claude Code in `.claude/skills/agent-browser/`, pinned in `skills-lock.json`. Update it with `npx skills update agent-browser -p`.

### Releasing

Releases are published to npm by [`.github/workflows/release.yml`](.github/workflows/release.yml) through npm trusted publishing, so no npm token exists. Set `version` in `package.json`, add a `CHANGELOG.md` entry, merge to `main`, then push a matching tag:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

The workflow checks that the tag matches the version, runs `bun run check` and the pack smoke test, then runs `npm publish`, which adds a provenance statement.

## License

Apache-2.0
