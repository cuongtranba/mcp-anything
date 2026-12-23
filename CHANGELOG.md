# Changelog

## Unreleased

- **Builder skill:** four lessons from adding group and post search to `mcp-facebook`: links that appear only on focus, lists that empty off-screen items, items a reader skips without an error, and pages that are empty when fetched.

## 0.7.0 — 2026-12-22

Finished site packages no longer need agent-browser.

- **Tools run in your installed Chrome:** mcp-anything now drives Chrome itself, so using a site package needs no agent-browser and no 356 MB browser download. It finds Chrome, Chromium, Chrome Canary or Brave; `MCPA_CHROME_BIN` names another. Tools still never touch your own browser's profile: each site gets a separate Chrome on an empty temporary profile, with no debugging port. agent-browser is needed only to build or repair a site ([ADR 0033](docs/decisions/0033-tools-run-on-their-own-chrome-driver.md)). Saved logins keep working.
- **Faster calls:** on the test site, a warm read takes 1.7 ms instead of 14.6, a read through the page's UI 13 ms instead of 297, and the first call 364 ms instead of 1,250.
- **Changed:** a page's `confirm` or `prompt` dialog is now answered with Cancel.
- **Changed:** closing the login window ends the login with `LOGIN_TIMEOUT` instead of opening it again.
- **Changed:** two servers for the same site each run their own Chrome; they used to share one.
- **`doctor`** checks that Chrome starts. In a site package, a missing agent-browser is not a failure.
- **API:** `runtime` and `Sessions` take the new `ChromeBrowser`; `AgentBrowser` stays for the builder's probe.
- **Compiled site packages:** `bun run compile` in a new site package builds `dist/<bin>`, one native executable (about 70 MB, for the platform you build on) that runs without Bun or `node_modules`. On an Apple silicon Mac its server starts in 19 ms instead of 73 ms and uses 36 MB of memory instead of 69 MB. Its `install` points the client at the executable. On macOS, choose **Always Allow** when the keychain asks about a new build. It needs only Chrome ([ADR 0032](docs/decisions/0032-site-packages-compile-to-one-executable.md)).
- **Breaking:** Bun 1.5 or newer is required (`bun upgrade`); `doctor` fails on an older one.

## 0.6.0 — 2026-12-22

Connecting a client logs you in to the site.

- **Authenticate logs you in to the site:** when a client connects to a site package over HTTP, allowing it now opens the site's login page and returns to the client once you are logged in. Before, the client got its access without any login, and its first tool call failed with `LOGIN_REQUIRED`. A login that still works is reused without a window ([ADR 0031](docs/decisions/0031-allowing-a-client-includes-the-site-login.md)).
- **No approval code on your own computer:** the consent page asks for the code only when others can reach the server (`--host`, `--public-url`) or with `--login-view stream`. A server running in the background had no terminal to show it.
- **Fix:** stopping a server more than 15 minutes after its last call replaced the saved login with a blank one, so every restart logged you out while `sites` still said `active`. Logins lost this way need one new login.
- **Fix:** on sites whose login check opens a page (Facebook, Reddit), the login window reloaded every 2 seconds and cleared what you were typing. The check now runs in a separate headless browser.

## 0.5.3 — 2026-12-15

- **Fix:** `builder_write` saved the version in the agent's copy of a manifest even when it was older than the saved one, so a site's version could go back (0.1.2 to 0.1.1). Changed content now always gets a version above the saved one, and unchanged content keeps it.

## 0.5.2 — 2026-12-15

- **Fix:** `builder_act` refused a snapshot ref to a field inside a shadow root (Reddit's post title) with "no element named … is on the page any more". The name check now looks inside open shadow roots, and the `locator` for such a field names its outermost shadow host, which `click`, `fill` and `type` reach ([ADR 0030](docs/decisions/0030-locators-and-ref-checks-see-into-shadow-roots.md)).

## 0.5.1 — 2026-12-15

UI steps that keep working when the site is in another language.

- **UI steps that work in every language:** `builder_act` now returns `locator` for `click`, `fill` and `type`: a unique CSS selector for the element built from attributes such as `name`, `type`, `id` or a test id, never from its text, label or placeholder, which follow the account's language ("Tìm kiếm" instead of "Search"). `builder_validate` and `builder_write` return `warnings` for UI steps that still find an element by visible words; they do not block the write.
- **Fix:** `builder_act` on a snapshot ref clicked another item when the page had reused the ref's node for it, as virtualized lists do (a ref for "Buy 1" clicked "Buy 2"). It now checks that the element still shows the name the snapshot gave it; if not, it acts on the one element with that name, or fails without acting when there is none or several. No extra agent-browser command.
- **`bun run bench:locators`:** a report-only benchmark of locator kinds, locale replay and snapshot refs after re-renders, on the fixture site.

## 0.5.0 — 2026-12-14

Read server-rendered pages, and reach sites behind bot walls.

- **Request strategies read server-rendered HTML:** `"response": {"format": "html"}` with an `extract.js` that gets the response as `doc` (parsed, its scripts never run) and returns JSON. A results page the site renders on the server is now one in-page fetch instead of opening, waiting for and scrolling the page.
- **The catalogue gets the agent to a request faster:** a value found in a page's inline script state becomes a suggested `regex` token instead of a volatile field; a field whose value came from an earlier response is linked to it (`links`); data requests to other origins are listed (`otherOrigins`) instead of dropped without a word; and `builder_endpoint` returns a **draft request** to start `builder_try_request` from.
- **`builder_try_request` `tryWithout`:** for reads, sends the request once more per listed field without it and reports which fields are needed, with `minimalRequest`.

- **Fix:** a site with no login no longer sends Chrome's `HeadlessChrome` user agent. Cloudflare-fronted sites (tierra.vn) answered every call with 403 until a headed probe had recorded a user agent, so a freshly installed site package failed for everyone else. Headless runtime and probe sessions now present the browser's own user agent as `Chrome`.
- **Fix:** a probe now catalogues a JSON API that the site serves as `application/javascript` or `text/plain` (VnExpress's `/microservice/weather`). The catalogue dropped it as a static script.
- **Fix:** a `triggeredBy` label for an action without a target read `press  Enter`, with two spaces.
- **Fix:** a probe now catalogues a page that an action opens in a new tab. agent-browser's recording missed a new tab's first load, so a site whose search opens its results in a new tab (VnExpress) had no search endpoint in the catalogue. The probe now opens that URL again in the new tab, on the site's origins only.
- **Fix:** a UI `click` on a CSS target now scrolls the element into view first. agent-browser reported a click on an element cut off by the bottom of the viewport as done, yet it landed outside the page, so a button at the bottom of a tall dialog (Facebook's Post) never fired.

## 0.4.0 — 2026-12-14

Log in from wherever you are.

- **Login links:** a tool that hits a login wall (`LOGIN_REQUIRED`, `SESSION_EXPIRED`, `CHALLENGE_REQUIRED`) now gives a one-time link (`/login/<ticket>`, valid 10 minutes) where you log in or solve the security check. On a client that can open URLs (MCP URL elicitation), the call asks it to open the link and carries on with its result once you are logged in. That happens for reads, and for writes only when nothing reached the site. A write that may have reached it still stops, with the link and a note to check first.
- **Log in from anywhere:** `serve --login-view window|stream`. `window` (the default on stdio and loopback) opens the login window on the server's machine. `stream` (the default off loopback) shows the login page live in the link's web page, after you type the approval code the server printed, so you can log in from another computer or a phone. `mcpa_login` gives a link in the stream view.

## 0.3.1 — 2026-12-14

- **Fix:** approving a client on the consent page in a browser failed with "Invalid Origin header: null". The page's referrer policy made browsers post the form without its origin.

## 0.3.0 — 2026-12-13

MCP over HTTP, with OAuth sign-in, on the 2026-07-28 protocol.

- **`serve --http`:** the same server over MCP Streamable HTTP at `/mcp` (default `127.0.0.1:7331`; `--port`, `--host`, `--public-url`). 2026-07-28 clients are served per request, with tool list changes on `subscriptions/listen` streams; 2025-era clients get sessions, a GET event stream and resumable SSE. Other host names and browser origins are refused.
- **OAuth 2.1 sign-in:** the server is its own authorization server (PKCE S256, Client ID Metadata Documents, dynamic registration, rotating refresh tokens, tokens bound to the server's URL and stored only as hashes). You approve each client on a consent page with the approval code the server prints. Scopes: `read` for read-only tools, `write` for tools that act for you. `--no-auth` is allowed on loopback only.
- **`clients`:** list approved HTTP clients; `clients revoke <id>|all` ends their access.
- **MCP SDK v2:** the engine moved from `@modelcontextprotocol/sdk` 1.x to `@modelcontextprotocol/server` 2.5, so stdio also serves 2026-07-28 clients. `mcpa_report` asks the user to confirm filing through `input_required` (elicitation) on clients that support it.

## 0.2.0 — 2026-12-13

mcp-anything becomes the engine and template; each site lives in its own repo.

- **`mcp-anything <url>`:** creates a site package for a website (`./mcp-<site>`, from `template/`), runs `bun install` and opens Claude Code or Codex there with the build task. `--goals`, `--agent`, `--id`, `--name`, `--dir`, `--no-install`.
- **Site packages:** `runSite(dir)` gives a package the whole CLI (`serve`, `install`, `login`, `logout`, `sites`, `eval`, `report`, `doctor`) for its one site. Its manifest is trusted as part of the package, `install` adds the package as its own MCP server, `serve` hides the builder unless `--builder` is given, and `builder_write` writes the package's `manifest.json`.
- **Breaking:** the bundled Reddit, Facebook and Google Maps manifests moved to [mcp-reddit](https://github.com/cuongtranba/mcp-reddit), [mcp-facebook](https://github.com/cuongtranba/mcp-facebook) and [mcp-google-maps](https://github.com/cuongtranba/mcp-google-maps). `mcp-anything serve` now serves only the manifests in `~/.mcp-anything/sites`. Saved logins are shared, so a package uses the session you already have.
- **Skill:** lessons from building those three sites on live accounts (imported logins, site pushback, React inputs, lazy lists, localized UI, ambiguous writes).

## 0.1.0 — 2026-12-13

First release.

- **Manifests:** a JSON format for a site's tools, each with request and UI strategies, evals, limits and an auth check, validated against `schema/manifest.schema.json`.
- **Runtime:** an MCP server (`serve`) that runs the tools through agent-browser in an isolated browser session per site, with encrypted saved logins (key in the OS keychain), write safety (`OUTCOME_UNKNOWN` after a submit, `RATE_LIMITED` on site pushback) and tool exposure that follows eval status.
- **Builder:** tools, a `build-site` prompt and a skill that let your own agent probe a site, write a manifest and prove each tool with evals.
- **CLI:** `install`, `doctor`, `login`, `logout`, `trust`, `eval` and `report` (redacted bug reports, filed only after you confirm).
- **Bundled sites:**
  - **Reddit:** search, read posts, post, comment, delete.
  - **Google Maps:** search places, read a place (read-only).
  - **Facebook:** list your posts, post with the audience always set to Only me, delete.
