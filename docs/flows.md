# Lifecycle flows

How the main flows run today, checked against the code on 2026-12-22. Each flow names the code that owns it and the tests that prove it. When a flow changes, update its diagram in the same commit.

Design and rules live in [SPEC](SPEC.md); the why lives in [decisions](decisions/README.md). This page shows the order of steps only.

- [Build a site package](#build-a-site-package)
- [A site tool call](#a-site-tool-call)
- [Fallback and write safety](#fallback-and-write-safety)
- [Tool status](#tool-status)
- [Login and session](#login-and-session)
- [Bug report](#bug-report)
- [HTTP client sign-in](#http-client-sign-in)
- [Release](#release)

## Build a site package

`mcp-anything <url>` makes the workspace; the user's agent does the rest with the builder tools ([0001](decisions/0001-the-host-agent-is-the-brain.md), [0019](decisions/0019-each-site-is-its-own-site-package.md)).

```mermaid
flowchart TB
  A["mcp-anything #lt;url#gt;"] --> B["copy template/ to ./mcp-#lt;site#gt;"]
  B --> C["git init, bun install"]
  C --> D["open claude or codex with the build task"]
  D --> E["agent follows skill/SKILL.md"]
  E --> F["builder_probe_start, builder_act x2"]
  F --> G["builder_probe_stop: endpoint catalogue"]
  G --> G2["builder_endpoint: draft request"]
  G2 --> H["builder_try_request, tryWithout / builder_try_ui"]
  H --> I["builder_validate, then builder_write"]
  I --> J["builder_eval"]
  J -->|a tool fails| H
  J -->|all verified| K["bun bin/serve.ts serve"]
```

- Code: [`src/scaffold.ts`](../src/scaffold.ts), [`src/server/builder.ts`](../src/server/builder.ts), [`src/probe/`](../src/probe/), [`src/site-package.ts`](../src/site-package.ts).
- Tests: [`test/site-package.e2e.test.ts`](../test/site-package.e2e.test.ts) (scaffold, write, serve, install), [`test/builder.e2e.test.ts`](../test/builder.e2e.test.ts) (probe, catalogue, links and tokens, draft request, replay verdict, `tryWithout`, html extract, write).
- Agent steps in detail: [`skill/SKILL.md`](../skill/SKILL.md) "The loop".

## A site tool call

One call to `<site>_<tool>`, from the MCP client to the page (SPEC §2 "Data flow").

```mermaid
sequenceDiagram
  participant C as MCP client
  participant S as site-tools.ts
  participant E as Executor
  participant L as SiteLimiter
  participant B as session (own Chrome)
  C->>S: tools/call site_tool
  S->>E: call(manifest, tool, input)
  E->>E: validate input (INPUT_INVALID)
  E->>L: wait for slot and pacing
  L->>B: ensure session, state loaded, on origin
  loop each strategy in order
    E->>B: request in page, or UI steps
    B-->>E: result or error
  end
  E->>E: validate output, maybe re-save state
  E-->>S: output and strategy used
  S-->>C: structuredContent and text
```

- Code: [`src/server/site-tools.ts`](../src/server/site-tools.ts), [`src/exec/executor.ts`](../src/exec/executor.ts), [`src/browser/limiter.ts`](../src/browser/limiter.ts), [`src/browser/chrome-driver.ts`](../src/browser/chrome-driver.ts), [`src/auth/sessions.ts`](../src/auth/sessions.ts).
- Tests: [`test/executor.e2e.test.ts`](../test/executor.e2e.test.ts), [`test/server.e2e.test.ts`](../test/server.e2e.test.ts) ("a tool call returns structured content that matches the output schema"), [`test/limiter.test.ts`](../test/limiter.test.ts), [`test/chrome.e2e.test.ts`](../test/chrome.e2e.test.ts) (new tabs, covered elements, dialogs, idle close, killed server).
- The builder's probe is the only flow that runs on agent-browser ([0033](decisions/0033-tools-run-on-their-own-chrome-driver.md)).
- A call that falls back marks a verified tool `degraded` (see [Tool status](#tool-status)).

## Fallback and write safety

What the executor does when a strategy fails ([0011](decisions/0011-writes-never-fall-back-after-a-possible-send.md), [0017](decisions/0017-site-pushback-stops-the-call.md)).

```mermaid
flowchart TB
  A["strategy fails"] --> B{"stopping class?"}
  B -->|yes| X["stop: return that error"]
  B -->|no| C{"write tool?"}
  C -->|no| N["try the next strategy"]
  C -->|yes| D{"preSend: nothing sent?"}
  D -->|yes| N
  D -->|no| U["stop: OUTCOME_UNKNOWN"]
  N --> E{"strategies left?"}
  E -->|yes| R["run it"]
  E -->|no| F["stop: last error"]
```

- Stopping classes (`STOPPING` in [`src/errors.ts`](../src/errors.ts)) include `LOGIN_REQUIRED`, `SESSION_EXPIRED`, `CHALLENGE_REQUIRED`, `RATE_LIMITED`, `OUTCOME_UNKNOWN` and `INPUT_INVALID`.
- `preSend` is set by [`src/exec/request.ts`](../src/exec/request.ts) (a 4xx, a 429), [`src/exec/tokens.ts`](../src/exec/tokens.ts) and [`src/exec/ui.ts`](../src/exec/ui.ts) (a step before the one marked `submits`).
- Tests in [`test/executor.e2e.test.ts`](../test/executor.e2e.test.ts): "a write that times out after sending returns OUTCOME_UNKNOWN and is not retried", "an HTTP 429 from the site stops the call instead of falling back to the UI", "when the API changes shape, a read falls back to the UI".

## Tool status

Status per tool, stored under the manifest hash ([0012](decisions/0012-eval-status-keyed-by-manifest-hash.md)).

```mermaid
stateDiagram-v2
  [*] --> unverified
  unverified --> verified: eval, every strategy passes
  unverified --> degraded: eval, some strategies pass
  unverified --> failing: eval, no strategy passes
  verified --> degraded: live call fell back
  degraded --> verified: eval passes again
  failing --> verified: eval passes again
  verified --> unverified: manifest edited
  degraded --> unverified: manifest edited
  failing --> unverified: manifest edited
```

- An eval sets the status afresh from its own result, whatever the status was before.
- Served: `verified` and `degraded`; a site package's `unverified` tools too. User-manifest tools that are `unverified` or `failing` need `serve --all`.
- A destructive tool with no evals of its own is `verified` when every strategy ran as another eval's cleanup.
- Code: [`src/evals/status.ts`](../src/evals/status.ts), [`src/evals/runner.ts`](../src/evals/runner.ts), [`src/server/site-tools.ts`](../src/server/site-tools.ts).
- Tests: [`test/evals.e2e.test.ts`](../test/evals.e2e.test.ts) ("editing the manifest resets every tool to unverified", "a live call that falls back marks the tool degraded, and drift evals name the failing strategy").
- The eval path to `degraded` differs from SPEC §9.3's wording: see [open questions](decisions/README.md#open-questions).

## Login and session

The session state machine is in [SPEC §8](SPEC.md#8-auth-and-session-lifecycle). Two ways into `Active`:

```mermaid
flowchart TB
  A["login"] --> B{"--from dia or chrome?"}
  B -->|no| C["headed window on loginUrl"]
  C --> D["poll auth.check, up to 10 min"]
  B -->|yes| E["read the site's cookies over CDP"]
  E --> F["set them in the tool's own browser"]
  F --> G["run auth.check"]
  D --> H["state save: state/#lt;id#gt;.json.enc"]
  G --> H
  H --> I["record user agent in profile/#lt;id#gt;.json"]
```

- Code: [`src/auth/sessions.ts`](../src/auth/sessions.ts), [`src/auth/import.ts`](../src/auth/import.ts), [`src/auth/keys.ts`](../src/auth/keys.ts).
- Tests: [`test/session.e2e.test.ts`](../test/session.e2e.test.ts), [`test/import.e2e.test.ts`](../test/import.e2e.test.ts); expiry and challenge in [`test/executor.e2e.test.ts`](../test/executor.e2e.test.ts).
- Decisions: [0004](decisions/0004-headed-login-encrypted-state.md), [0010](decisions/0010-browser-isolation.md), [0016](decisions/0016-login-import-from-a-signed-in-browser.md).

### Login link

A site tool that hits a login wall gives a login link and carries on after the user logs in ([SPEC §8.1](SPEC.md#81-login-links), [0025](decisions/0025-login-links-resume-the-call.md)).

```mermaid
flowchart TB
  A["site tool hits LOGIN_REQUIRED, SESSION_EXPIRED or CHALLENGE_REQUIRED"] --> B["login link: /login/#lt;ticket#gt;, 10 min"]
  B --> C{"read, or nothing sent, and client opens URLs?"}
  C -->|no| D["error with the link in its text"]
  C -->|yes| E["input_required: URL elicitation + sealed state"]
  E --> F{"login view"}
  F -->|window| G["page opens the login window here"]
  F -->|stream| H["approval code, then live page over /ws"]
  G --> I["auth.check passes, state saved encrypted"]
  H --> I
  I --> J["retry with the state: the tool runs"]
```

- Code: [`src/server/login-wall.ts`](../src/server/login-wall.ts), [`src/auth/login-runs.ts`](../src/auth/login-runs.ts), [`src/server/login-page.ts`](../src/server/login-page.ts), [`src/server/site-tools.ts`](../src/server/site-tools.ts).
- Tests: [`test/login-link.e2e.test.ts`](../test/login-link.e2e.test.ts).
- Decisions: [0025](decisions/0025-login-links-resume-the-call.md), [0011](decisions/0011-writes-never-fall-back-after-a-possible-send.md).

## Bug report

Nothing is filed without a preview the user saw ([0005](decisions/0005-redacted-reports-filed-only-after-confirmation.md), SPEC §10.5).

```mermaid
sequenceDiagram
  participant A as agent or CLI
  participant R as mcpa_report
  participant G as gh or issue URL
  A->>R: preview reportId
  R->>R: redact, fail-closed scan, signature
  R-->>A: exact title and text, confirmToken
  Note over A: the user reads it and says yes
  A->>R: file reportId with confirmToken
  R->>R: token matches and report unchanged?
  R->>G: create issue, or comment on a match
  G-->>A: issue URL
```

- A wrong, reused or stale token gives `REPORT_UNCONFIRMED`; a live secret in the text gives `REPORT_BLOCKED`.
- Code: [`src/server/report-tool.ts`](../src/server/report-tool.ts), [`src/debug/`](../src/debug/), [`src/redact.ts`](../src/redact.ts).
- Tests: [`test/report.e2e.test.ts`](../test/report.e2e.test.ts).

## HTTP client sign-in

An MCP client connects to `serve --http` for the first time (SPEC §15, [0024](decisions/0024-http-serving-needs-oauth-and-the-users-approval.md), [0031](decisions/0031-allowing-a-client-includes-the-site-login.md)).

```mermaid
sequenceDiagram
  participant C as MCP client
  participant S as serve --http
  participant U as user in the browser
  C->>S: POST /mcp without a token
  S-->>C: 401, resource_metadata and scope="read"
  C->>S: GET protected resource and authorization server metadata
  C->>S: POST /register, or a client_id metadata URL
  C->>U: open /authorize with PKCE S256, state and resource
  U->>S: Allow (with the approval code when others can reach the server)
  opt site package with auth.required
    S-->>U: login link, unless the saved login still works
    U->>S: logs in to the site
  end
  S-->>C: redirect with code, state and iss
  C->>S: POST /token with the code_verifier
  S-->>C: access token for /mcp, rotating refresh token
  C->>S: POST /mcp with the bearer token
  S-->>C: tools, results and listen streams
```

- A tool that is not read-only, called with a read token, gets 403 `insufficient_scope` with `scope="read write"`; the client asks the user again.
- A browser `Origin` or a `Host` that is not the server's own gets 403 before anything else.
- Code: [`src/server/http.ts`](../src/server/http.ts), [`src/server/oauth.ts`](../src/server/oauth.ts), [`src/server/login-page.ts`](../src/server/login-page.ts).
- Tests: [`test/http.e2e.test.ts`](../test/http.e2e.test.ts), [`test/connect.e2e.test.ts`](../test/connect.e2e.test.ts).

## Release

Tagging publishes, so it needs the owner's OK ([0018](decisions/0018-publish-only-through-trusted-publishing.md)).

```mermaid
flowchart TB
  A["bump version, CHANGELOG entry"] --> B["push to main"]
  B --> C["CI green"]
  C --> D["owner OK"]
  D --> E["git tag vX.Y.Z and push the tag"]
  E --> F["release.yml: tag matches version"]
  F --> G["bun run check, bun run smoke"]
  G --> H["npm publish with provenance"]
```

- Steps: [`.claude/skills/release/SKILL.md`](../.claude/skills/release/SKILL.md).
- Workflow: [`.github/workflows/release.yml`](../.github/workflows/release.yml).
