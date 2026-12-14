@AGENTS.md

## Claude Code

- Path-scoped rules in `.claude/rules/` load when you touch matching files: manifest schema, template and scaffold, tests, security-sensitive code, and docs.
- Project skills: `verify-change` before any commit, `release` for a version, `mcp-anything` to build or repair a site with the builder tools, `agent-browser` for the browser CLI.
- `.claude/settings.json` allows the read-only and gate commands; tagging asks first, and reading saved browser state or HAR files is denied.
- A Stop hook (`scripts/docs-sync-hook.ts`) sends you back once when code changed but the docs it needs did not (`docs/contributing.md` "Update docs with the change"). Update them, or say in one line why no reader can see the change.
