---
paths:
  - "test/**"
  - "bunfig.toml"
---

# Tests

- Each test protects a promise users rely on. Before adding one, name the realistic bug it would catch.
- No mocks, spies or patched globals. Use a real Chrome, the real agent-browser, `test/fixture-site/`, the MCP SDK client over stdio (`test/mcp-client.ts`) and real subprocesses. A fake is fine only when it is a real program (like the fake `gh` script).
- Import from `src/index.ts` or spawn the CLI; never import internal modules.
- Poll with `waitFor` from `test/e2e-env.ts`; never sleep for a fixed time.
- Clean up browsers and temp homes in `afterAll` (`env.cleanup()`). Keep the real `HOME` for anything that starts agent-browser (socket paths are limited to 103 bytes).
- Live websites never run in tests or CI.
- Titles state the behaviour; a regression test names the bug. No `.only` or `.skip` in commits.
