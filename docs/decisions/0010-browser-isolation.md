# 0010 The driver uses its own browser, never the user's

Date: 2026-12-13. Status: accepted, amended. One exception: [0016](0016-login-import-from-a-signed-in-browser.md). Amended by [0033](0033-tools-run-on-their-own-chrome-driver.md) (tools run on their own Chrome; the rules below hold for the builder's probe).

## Context

A user's `~/.agent-browser/config.json` may set `"cdp"`, which attaches agent-browser to their everyday browser (seen on the author's machine). Inheriting it would let tools act in, and read from, every site the user is signed in to.

## Decision

Every agent-browser spawn gets:

- `AGENT_BROWSER_CONFIG` pointing at `~/.mcp-anything/agent-browser.json`;
- `--namespace` for mcp-anything, so sockets and restore dirs are its own;
- one session per site (`mcpa-<site>`, or `mcpa-login-<site>` for login);
- the encryption key at daemon launch.

Never `--cdp`, `--auto-connect` or `--profile`. `src/browser/` is the only code that spawns agent-browser.

## Consequences

- CI points the user-level config at a CDP port on purpose, to prove the driver ignores it.
- Builder actions stay allowlisted: no eval passthrough, network routing, cookie or state commands (AGENTS.md invariant 7).

## Sources

- [SPEC §2 "Browser isolation"](../SPEC.md#browser-isolation-required), §11
- [`src/browser/driver.ts`](../../src/browser/driver.ts)
- `.github/workflows/ci.yml` (the CDP config step)
- Commit `83231f0` (M2), [AGENTS.md](../../AGENTS.md) invariant 2
