# 0033 Tools run on mcp-anything's own Chrome driver; agent-browser is only for building

Date: 2026-12-22. Status: accepted.
Amends: [0004](0004-headed-login-encrypted-state.md) (who encrypts the state), [0010](0010-browser-isolation.md) (what isolation means at run time), [0025](0025-login-links-resume-the-call.md) (where the live login page comes from), [0027](0027-performance-is-gated.md) (what the baseline counts), [0032](0032-site-packages-compile-to-one-executable.md) (what a compiled package needs).

## Context

Someone who only uses a finished site package had to install agent-browser through npm and download its Chrome (356 MB on disk), though most of them already have Chrome. The owner asked for finished packages without that dependency.

The runtime uses a small part of agent-browser: open, evaluate, find, click, fill, wait, cookies and state. The builder's probe uses much more of it: HAR recording, accessibility snapshots with refs, and WebMCP discovery.

`Bun.WebView` was tried first. It cannot open a login window, and its WebKit backend has no cookie API.

## Decision

- **Tools, logins, evals and auth checks** run on `ChromeBrowser` ([`src/browser/chrome-driver.ts`](../../src/browser/chrome-driver.ts)), which speaks the Chrome DevTools Protocol itself. **Only the builder's probe** runs on agent-browser.
- **Which Chrome:** `MCPA_CHROME_BIN`, else an installed Chrome, Chromium, Chrome Canary or Brave, else the Chrome agent-browser downloaded. The probe is pointed at the same one.
- **Isolation:** only the program is shared with the user's browser. Each session is a new process on a new, empty 0700 profile in the temp directory, removed when it closes. It is driven over a private pipe (`--remote-debugging-pipe`), so there is no debugging port another program could connect to. The profiles of killed mcp-anything processes are removed at the next browser start.
- **Life:** a session's Chrome belongs to the process that started it and ends with it, also after `kill -9`. It closes after 15 idle minutes and starts again, logged in, on the next call.
- **State files keep agent-browser's format** (AES-256-GCM, the same key), so existing logins still work and the probe can open them. mcp-anything encrypts them in memory; no plaintext state file is written.
- **Dialogs:** `alert` is accepted. `confirm` and `prompt` are answered with Cancel: a tool never agrees to something its manifest did not say.
- **Clicks** need a visible, still and uncovered element, and fail otherwise.
- `doctor` requires Chrome everywhere. It requires agent-browser only for `mcp-anything` itself; a site package reports it as needed for building only.
- The command words are the same for both drivers, so steps, traces and the bench read as before.

## Consequences

- A compiled site package needs a Chrome-based browser and nothing else.
- On macOS each newly compiled executable must be allowed once to read the state key from the keychain, because it is a different program from `bun`.
- Calls no longer start a process per command. Against the previous commit on one machine (`bun run bench:ab`, 2026-12-22, macOS arm64, medians): cold read 1250 → 364 ms, warm request read 14.6 → 1.7 ms, UI read 297 → 13 ms.
- Two servers for the same site no longer share a browser. Each has its own Chrome and memory, and the last one to save its cookies wins.
- While a browser runs, its temporary profile holds that site's cookies on disk, readable only by the user, as it did under agent-browser.
- mcp-anything now owns page actions (locators, clicks, keys, waits) and must keep them right as Chrome changes. The fixture tests cover them.
- The installed Chrome updates itself, so its version is not pinned.
- On macOS the driver turns off Chrome's copy of its own app at start (`MacAppCodeSignClone`). With it, starts at the same time failed.

## Sources

- [`src/browser/chrome.ts`](../../src/browser/chrome.ts), [`src/browser/chrome-session.ts`](../../src/browser/chrome-session.ts), [`src/browser/state-file.ts`](../../src/browser/state-file.ts), [`src/runtime.ts`](../../src/runtime.ts)
- [`test/chrome.e2e.test.ts`](../../test/chrome.e2e.test.ts): "a killed server leaves no Chrome running and no profile with the login behind", "a confirm dialog is answered with Cancel and the page goes on"
- [`test/site-package.e2e.test.ts`](../../test/site-package.e2e.test.ts): "a compiled site package runs its tools and installs itself with no agent-browser, Bun project or folder"
- [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/)
