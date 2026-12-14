import {
  type CallToolResult,
  type InputRequiredResult,
  inputRequired,
  inputResponse,
} from "@modelcontextprotocol/server";
import { LOGIN_LINK_TTL_MS } from "../auth/login-runs.ts";
import { type ErrorClass, McpaError } from "../errors.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { Runtime } from "../runtime.ts";
import { type CallContext, fail } from "./tooldef.ts";

/** The errors a login link fixes: no login, an expired session, a security challenge. */
export const LOGIN_WALL: ReadonlySet<ErrorClass> = new Set([
  "LOGIN_REQUIRED",
  "SESSION_EXPIRED",
  "CHALLENGE_REQUIRED",
]);

const MINUTES = Math.round(LOGIN_LINK_TTL_MS / 60_000);

/**
 * A tool call hit a login wall. When the call can safely run again (nothing was sent, or it only
 * reads) and the client can open a URL, ask it to open a login link and resume this same call once
 * the user has logged in. Otherwise return the error with the link in it.
 */
export async function loginWall(
  rt: Runtime,
  m: Manifest,
  tool: string,
  err: McpaError,
  call: CallContext | undefined,
  resumable: boolean,
): Promise<CallToolResult | InputRequiredResult> {
  let url: string;
  let runId: string;
  try {
    const link = await rt.logins.link(m);
    url = link.url;
    runId = link.run.id;
  } catch {
    return fail(err);
  }
  const what = err.errorClass === "CHALLENGE_REQUIRED" ? "solve the security check" : "log in";
  if (resumable && call?.canElicitUrl)
    return askToOpen(
      rt,
      m,
      tool,
      call,
      url,
      runId,
      `${m.site.name} needs you to ${what}. Open the link to do it; the request carries on when you are done.`,
    );
  return fail(
    err,
    resumable
      ? `To ${what}, ask the user to open ${url} (valid ${MINUTES} minutes), then call this tool again.`
      : `To ${what}, ask the user to open ${url} (valid ${MINUTES} minutes). This write may have reached ${m.site.name} before the session ended: after the login, check with a read tool before calling it again.`,
  );
}

/** Ask the client to open a login link; the retry comes back with the sealed state. */
export function askToOpen(
  rt: Runtime,
  m: Manifest,
  tool: string,
  call: CallContext,
  url: string,
  runId: string,
  message: string,
): InputRequiredResult {
  return inputRequired({
    inputRequests: { login: inputRequired.elicitUrl({ message, url }) },
    requestState: rt.logins.seal({
      run: runId,
      site: m.site.id,
      tool,
      client: call.clientId ?? "",
    }),
  });
}

/**
 * The retry of a call that asked the user to open a login link: wait for that login. Returns
 * "resume" once it is done, a failure when it is not, or undefined when the call carries no login
 * state of this tool, site and client (then it runs as a fresh call).
 */
export async function afterLoginLink(
  rt: Runtime,
  m: Manifest,
  tool: string,
  call: CallContext | undefined,
): Promise<"resume" | CallToolResult | undefined> {
  const s = rt.logins.open(call?.requestState);
  if (!s || s.site !== m.site.id || s.tool !== tool || s.client !== (call?.clientId ?? ""))
    return undefined;
  const answer = inputResponse(call?.inputResponses, "login");
  if (answer.kind === "elicit" && answer.action !== "accept")
    return fail(
      new McpaError("LOGIN_REQUIRED", `the user did not open the login link for ${m.site.name}`),
    );
  const run = await rt.logins.wait(s.run);
  if (run?.state === "done") return "resume";
  return fail(
    run?.error ??
      new McpaError(
        "LOGIN_TIMEOUT",
        `the login to ${m.site.name} did not finish before its link expired`,
      ),
  );
}
