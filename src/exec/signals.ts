import { matchesAny, type Sessions } from "../auth/sessions.ts";
import { McpaError } from "../errors.ts";
import type { Manifest } from "../manifest/schema.ts";

export interface Observation {
  status?: number;
  url?: string;
  /** Response text or page title; only the start is inspected. */
  text?: string;
}

/**
 * Turn an observed response or page into a stopping error when it shows a challenge or an
 * expired session, and record the site status so later calls fail fast.
 */
export async function checkSignals(m: Manifest, sessions: Sessions, o: Observation): Promise<void> {
  const auth = m.auth;
  if (!auth) return;
  const id = m.site.id;
  const text = (o.text ?? "").slice(0, 4000).toLowerCase();
  const challenged =
    (o.url && matchesAny(o.url, auth.challenge.urlPatterns)) ||
    auth.challenge.textPatterns.some((p) => text.includes(p.toLowerCase()));
  if (challenged) {
    await sessions.setStatus(id, "challenged", o.url);
    throw new McpaError(
      "CHALLENGE_REQUIRED",
      `${m.site.name} showed a security challenge. Every call to this site is paused until you solve it: call mcpa_login with site "${id}".`,
      { status: o.status },
    );
  }
  const expired =
    (o.status !== undefined && auth.expired.statuses.includes(o.status)) ||
    (o.url && matchesAny(o.url, auth.expired.urlPatterns));
  if (expired) {
    await sessions.setStatus(id, "expired", o.url);
    throw new McpaError(
      "SESSION_EXPIRED",
      `${m.site.name} session expired; call mcpa_login with site "${id}".`,
      {
        status: o.status,
      },
    );
  }
}
