# %%package%%

An MCP server for [%%host%%](%%url%%), built with [mcp-anything](https://github.com/cuongtranba/mcp-anything). It works through **your own logged-in browser session**, in your installed Chrome.

> ⚠️ Automating a website with your own account may break its terms of service and can get your account restricted. This is a personal, local tool: it acts as you at human speed and stops at the first security challenge. Your cookies never leave your machine.

## Requirements

- [Bun](https://bun.sh) ≥ 1.5
- Google Chrome, or another Chromium-based browser (tools use it on a separate empty profile, never your own)
- Only to change the tools: [agent-browser](https://github.com/vercel-labs/agent-browser) ≥ 0.37 (`npm i -g agent-browser`)

## Install

```sh
bunx %%package%% install --client claude-code   # or claude-desktop, cursor, print
bunx %%package%% login                          # log in once; --from dia|chrome reuses a browser you are signed in to
bunx %%package%% eval                           # prove the tools work on your account
```

To run it as an HTTP server that clients sign in to (OAuth; you allow each client in the browser, and log in to the site there if you have not yet):

```sh
bunx %%package%% serve --http --port 7341
claude mcp add --transport http %%bin%% http://127.0.0.1:7341/mcp
```

## Tools

_Filled in when the tools are built and verified._

## Development

This repository is a site package: `manifest.json` describes the site and mcp-anything does the rest. See [AGENTS.md](AGENTS.md).
