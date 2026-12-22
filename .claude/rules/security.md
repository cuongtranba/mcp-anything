---
paths:
  - "src/redact.ts"
  - "src/debug/**"
  - "src/auth/**"
  - "src/browser/**"
  - "src/probe/**"
  - "src/server/http.ts"
  - "src/server/oauth.ts"
---

# Security-sensitive code

- Secrets (cookies, tokens, the state key, usernames, ids) never reach traces, reports, catalogue output, logs or test output. Redaction is applied when data is written, not when it is shown.
- The report secret scan fails closed: block with `REPORT_BLOCKED`, never strip and send.
- State is written only encrypted (`.json.enc`, 0600), with the key from the OS keychain or `MCPA_STATE_KEY`. Never fall back to plaintext.
- Tools run in a Chrome of their own: a new 0700 temporary profile, a private pipe, no debugging port, and the profile removed when it closes.
- Every agent-browser spawn (the builder's probe) gets mcp-anything's own config file and namespace, and the encryption key at daemon launch. Never inherit the user's `~/.agent-browser/config.json`.
- Builder actions stay allowlisted: no eval passthrough, network routing, cookie or state commands.
- Add a redaction test with planted secrets for any new output path.
- HTTP serving (SPEC §15): never accept a token this server did not issue, never store a token unhashed, never log one, and keep `--no-auth` loopback-only.
