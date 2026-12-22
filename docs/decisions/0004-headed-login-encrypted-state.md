# 0004 Headed login once, encrypted state, key in the OS keychain

Date: 2026-12-13. Status: accepted, amended. Alias: SPEC decision **D4**. Amended by [0016](0016-login-import-from-a-signed-in-browser.md) (a login can also be imported) and [0025](0025-login-links-resume-the-call.md) (a login link; the login can be shown live in its page) and [0033](0033-tools-run-on-their-own-chrome-driver.md) (mcp-anything encrypts the state itself).

## Context

Tools act as the user, so they need the user's session. Typing passwords into the tool, or keeping cookies in plain files, would put the account at risk.

## Decision

- The user logs in once in a visible (headed) window. Later runs are headless.
- Browser state is saved AES-256-GCM encrypted by agent-browser, as `state/<id>.json.enc` (0600).
- The key is 32 random bytes in the OS keychain (`Bun.secrets`), or `MCPA_STATE_KEY` where no keychain exists. Never a plaintext fallback.
- The key is set when the daemon launches; a key given only to a later `state save` is ignored by agent-browser.

## Consequences

- `doctor` names any plaintext state file and exits non-zero.
- Headless Linux and CI need `MCPA_STATE_KEY`.

## Sources

- [SPEC §1 D4, §8](../SPEC.md#8-auth-and-session-lifecycle)
- [`src/auth/keys.ts`](../../src/auth/keys.ts), [`src/auth/sessions.ts`](../../src/auth/sessions.ts)
- [`test/session.e2e.test.ts`](../../test/session.e2e.test.ts): "login saves only an encrypted state file, with no cookie value in it"
- [`test/install-doctor.test.ts`](../../test/install-doctor.test.ts): "names a plaintext state file and exits non-zero"
