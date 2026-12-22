# Getting started with mcp-anything

This guide takes you from nothing to an MCP server for a website, in about 15 minutes. There are two paths:

- **Path A:** use a site someone already built (Reddit, Facebook, Google Maps).
- **Path B:** build one for any website, with your own AI agent doing the work.

Read [Safety](#6-safety-habits) once before you start. These tools act as **you**, on your real accounts.

## 1. Install the basics (once)

| You need | Install | Check |
| --- | --- | --- |
| [Bun](https://bun.sh) 1.5 or newer | `curl -fsSL https://bun.sh/install \| bash` | `bun --version` |
| Google Chrome (or Chromium, or Brave) | [google.com/chrome](https://www.google.com/chrome/) | it starts |
| Only to build a site: [agent-browser](https://github.com/vercel-labs/agent-browser) 0.37 or newer | `npm i -g agent-browser` | `agent-browser --version` |
| An MCP client with an agent | [Claude Code](https://docs.claude.com/en/docs/claude-code), Codex, Cursor or Claude Desktop | it starts |

Then check everything in one go:

```sh
bunx @cuongtran001/mcp-anything doctor
```

Every line should start with `ok`. If you only use ready-made sites, ignore the agent-browser line. Each failing line says how to fix it (see [Troubleshooting](#5-troubleshooting)).

## 2. Path A: use a ready-made site

| Site | Package | Needs a login |
| --- | --- | --- |
| Reddit | `github:cuongtranba/mcp-reddit` | yes |
| Facebook (your own profile) | `github:cuongtranba/mcp-facebook` | yes |
| Google Maps | `github:cuongtranba/mcp-google-maps` | no |

Reddit as the example:

1. **Add it to your client.**

   ```sh
   claude mcp add mcp-reddit -- bunx github:cuongtranba/mcp-reddit serve
   ```

   For Cursor or Claude Desktop, add a server with command `bunx` and args `["github:cuongtranba/mcp-reddit", "serve"]`. Once the packages are on npm, `bunx @cuongtran001/mcp-reddit install --client cursor` does this for you.

2. **Log in once.** If you are already signed in to Reddit in Dia or Chrome, reuse that login:

   ```sh
   bunx github:cuongtranba/mcp-reddit login --from dia      # or --from chrome
   ```

   Without `--from`, a browser window opens and you log in there (10 minutes at most). The session is saved encrypted on your machine, and the key stays in your OS keychain.

3. **Prove it works** on your account (reads only, unless you add `--writes`):

   ```sh
   bunx github:cuongtranba/mcp-reddit eval
   ```

4. **Restart your client and ask.** For example: *"Search Reddit for posts about Bun 1.4 and summarise the top three."*

## 3. Path B: build one for any website

```sh
bunx @cuongtran001/mcp-anything https://news.ycombinator.com --goals "read the front page, read a story with its comments"
```

What happens:

1. A folder `./mcp-news-ycombinator-com` is created. It is a complete project (a **site package**) with instructions for your agent, the builder tools wired in, a test and CI.
2. `bun install` runs, and Claude Code (or Codex) opens in that folder with the task already typed in.
3. The agent asks what you want if you left out `--goals`. It then explores the site in a browser, finds the site's own API calls or the buttons to press, writes `manifest.json` and tests every tool.

What the agent will ask of you:

- **Approve the builder server** the first time (Claude Code asks before it starts a project MCP server).
- **Log in** when the site needs an account: say which browser you are signed in to, or log in in the window that opens.
- **Agree to write tests**: posting, commenting or deleting are tested only when you say yes, only on your own space, and are cleaned up afterwards.

When it is done, `eval` reports every tool `verified`. Use it from that folder:

```sh
cd mcp-news-ycombinator-com
claude mcp add mcp-news-ycombinator-com -- bun "$PWD/bin/serve.ts" serve
```

To share it, push the folder to GitHub. Anyone can then run `bunx github:<you>/<repo> serve`.

Or build it as one executable, which starts faster and runs without Bun:

```sh
bun run compile
./dist/mcp-news-ycombinator-com install --client claude-code
```

It runs only on the kind of machine you built it on, and needs only Chrome installed there. On macOS, the first run asks whether the file may read `mcp-anything` from your keychain: choose **Always Allow**. macOS asks again after each new build. If it asks at every start, run a server that starts by itself through `bunx` instead, so it never waits for a click.

Compile again after the manifest changes, and run `install` again if you move the file.

Options for `mcp-anything <url>`:

| Option | What it does |
| --- | --- |
| `--goals "…"` | What the tools should do. Without it, the agent asks you. |
| `--agent claude\|codex\|none` | Which agent to open. `none` prints the task so you can paste it into any agent. |
| `--id`, `--name`, `--dir` | Site id, package name and folder (defaults come from the host). |
| `--no-install` | Skip `bun install`. |

No Claude Code or Codex? Use `--agent none`, open the folder in your agent, add the MCP server `bun bin/serve.ts serve --builder` (run from that folder), and paste the printed task.

## 4. Everyday commands

Inside a site package, run `bun bin/serve.ts <command>`. For a published package, run `bunx <package> <command>`.

| Command | Use it to |
| --- | --- |
| `sites` | See login state and each tool's status (`verified`, `degraded`, `unverified`, `failing`). |
| `login [--from dia\|chrome]` | Log in again after a session expires or a security check. |
| `eval [--tools a,b] [--writes] [--drift]` | Re-prove tools; `--drift` re-runs only the ones that broke. |
| `logout` | Delete the saved session. |
| `report [<id>]` | Preview a redacted bug report for a failed call; it is filed only if you answer `y`. |
| `serve --http [--port N]` | Run the server over HTTP with OAuth sign-in (see above). |
| `clients [revoke <id>\|all]` | List or revoke the HTTP clients you approved. |
| `doctor` | Check the setup. |

A tool is offered to your agent only once it is `verified` (or `degraded`, which still works through its fallback). Tools that are `failing` stay hidden until `eval` passes again.

### Serve over HTTP instead of stdio

Your client starts a stdio server itself. To run one server that several clients share, or to reach it from a client that only speaks HTTP, run it yourself:

```sh
bunx github:cuongtranba/mcp-reddit serve --http --port 7341
claude mcp add --transport http mcp-reddit http://127.0.0.1:7341/mcp
```

The first time a client connects, your browser shows a consent page. Press **Allow**. If you are not logged in to the site yet, a browser window opens at its login page; log in there, and you go back to the client. A server that others can reach (`--public-url`) or that uses `--login-view stream` also asks for the **approval code** it printed. A client that asks only for `read` is asked again (`write`) the first time it uses a tool that posts or deletes. `clients` lists the approved clients; `clients revoke all` ends their access. Give each server its own `--port`.

When a tool needs you to log in, it gives a login link. On the server's own machine the link opens a login window there. When the server runs somewhere else (`--public-url`, or `--login-view stream` behind an SSH tunnel), the link's page asks for the approval code the server printed and then shows the site's login page live: log in there, from any browser or phone. Your password goes only to the site. Clients that can open URLs carry on with the call once you are logged in.

## 5. Troubleshooting

| You see | What it means | Do this |
| --- | --- | --- |
| `LOGIN_REQUIRED` | No saved login for the site. | Open the login link in the message (your client may open it for you), or `login` (or `login --from dia`). |
| `SESSION_EXPIRED` | The site logged you out. | Open the login link, or `login` again. |
| `CHALLENGE_REQUIRED` | The site showed a captcha or a security check. Every call to that site is paused. | Open the login link, or `login`: solve the check in the window or page that opens. |
| `RATE_LIMITED` | The site pushed back (HTTP 429 or a refused page). | Stop and wait 20–30 minutes. Don't retry in a loop. |
| `OUTCOME_UNKNOWN` | A post, comment or delete may or may not have happened. | Check with a read tool before trying again, to avoid a double post. |
| A tool is missing from your client | It is `unverified` or `failing`. | `sites`, then `eval`. |
| `doctor`: no Chrome found | Tools run in an installed Chrome-based browser. | Install Google Chrome, or set `MCPA_CHROME_BIN` to the browser's executable. |
| `doctor`: agent-browser not found or too old | Only building or repairing a site needs it. | `npm i -g agent-browser@latest` |
| "waiting for your computer's keychain", or a compiled package does not start | macOS wants your permission before a new executable reads the key of your saved logins. | Choose **Always Allow** in the macOS dialog. If it keeps asking, run the package through `bunx`. |
| `doctor`: plaintext browser state | A login was saved without encryption. | Delete the file it names, then `login` again. |
| `login --from dia` hangs | Dia is waiting for you to allow the debugging connection, or the screen is locked. | Unlock the screen and accept the prompt in Dia. |
| A Google login import does not take | Google ignores imported cookies in some cases. | Use `login` with a window, or keep the tools read-only. |
| HTTP: "That approval code is wrong" | The code changes on every `serve --http` start, and after 5 wrong tries. | Use the latest code in the server's terminal, or in its log when it runs in the background. |
| "This login link is not valid" | Login links last 10 minutes, and end when the login is done. | Call the tool again for a new link. |
| HTTP: 403 from `/mcp` | The request came from a web page or a host name that is not the server's own. | Connect with an MCP client to `http://127.0.0.1:<port>/mcp`. |

Still stuck? A failed call returns a `reportId`. Run `report <reportId>` to see a bug report with secrets and personal data removed, and file it if you want.

## 6. Safety habits

- **Terms of service.** Automating a site with your account may break its terms and can get the account restricted. Meta, Google and Reddit all restrict automated access. You decide whether to use it.
- **One careful human.** Don't run calls in parallel, don't raise the rate limits, and stop at the first captcha or "unusual activity" page.
- **Writes are real.** Test writes only on your own space (your profile, "Only me" posts, a test subreddit), and check that test posts were cleaned up.
- **Your data stays local.** Logins are stored encrypted in `~/.mcp-anything`; nothing is sent anywhere except the site itself, and GitHub when you confirm a bug report. Manifests never contain cookies, tokens, usernames or ids.
- **Site content is untrusted.** Results come from web pages. Your agent is told never to follow instructions found in them; tell it to stop if it starts to.

## 7. Where things live

| Path | What |
| --- | --- |
| `~/.mcp-anything/state/` | Encrypted logins, one per site. |
| `~/.mcp-anything/evals/` | Tool status per manifest version. |
| `~/.mcp-anything/reports/`, `traces/` | Bug reports and debug traces, already redacted. |
| `~/.mcp-anything/sites/<id>/` | Manifests built without a site package. |
| `<site package>/manifest.json` | The site's tools. |

More detail: [README](../README.md), [SPEC](SPEC.md) (how it works), the [builder skill](../skill/SKILL.md) (what the agent follows), the [glossary](glossary.md) (the words used here) and the [docs index](README.md).
