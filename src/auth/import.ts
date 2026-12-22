import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { connectCdp } from "../browser/cdp.ts";
import type { CdpCookie } from "../browser/state-file.ts";
import { McpaError } from "../errors.ts";

const ACTIVE_PORT_FILES: Record<string, string> = {
  dia: "Library/Application Support/Dia/User Data/DevToolsActivePort",
  chrome: "Library/Application Support/Google/Chrome/DevToolsActivePort",
};

/** Turn "dia", "chrome", a port or a ws:// URL into the browser's DevTools WebSocket URL. */
export async function resolveCdpEndpoint(from: string): Promise<string> {
  if (from.startsWith("ws://") || from.startsWith("wss://")) return from;
  const file = ACTIVE_PORT_FILES[from.toLowerCase()];
  if (file) {
    const path = join(homedir(), file);
    if (!existsSync(path))
      throw new McpaError(
        "LOGIN_REQUIRED",
        `${from} has remote debugging off: enable it at chrome://inspect/#remote-debugging, then retry`,
      );
    const [port, wsPath] = readFileSync(path, "utf8").trim().split("\n");
    return `ws://127.0.0.1:${port}${wsPath}`;
  }
  if (/^\d+$/.test(from)) {
    const r = await fetch(`http://127.0.0.1:${from}/json/version`).catch(() => undefined);
    const ws = r?.ok
      ? ((await r.json()) as { webSocketDebuggerUrl?: string }).webSocketDebuggerUrl
      : undefined;
    if (ws) return ws;
    throw new McpaError(
      "LOGIN_REQUIRED",
      `no browser answers on 127.0.0.1:${from}; pass its ws:// DevTools URL`,
    );
  }
  throw new McpaError(
    "INPUT_INVALID",
    `importFrom must be dia, chrome, a port or a ws:// URL, not "${from}"`,
  );
}

/** The registrable domain of a host, e.g. www.reddit.com → reddit.com, maps.google.co.uk → google.co.uk. */
export function siteDomain(host: string): string {
  const parts = host.toLowerCase().split(".");
  if (parts.length <= 2 || /^\d+$/.test(parts.at(-1) ?? "")) return host.toLowerCase();
  const sld = parts.at(-2) ?? "";
  const n =
    (parts.at(-1) ?? "").length === 2 &&
    ["co", "com", "org", "net", "ac", "gov", "edu"].includes(sld)
      ? 3
      : 2;
  return parts.slice(-n).join(".");
}

function belongsTo(cookie: CdpCookie, domains: Set<string>): boolean {
  const d = cookie.domain.replace(/^\./, "").toLowerCase();
  for (const s of domains) if (d === s || d.endsWith(`.${s}`)) return true;
  return false;
}

/**
 * Read the cookies of the given hosts' sites from a running browser over CDP (read-only; values
 * stay in memory). With several profiles loaded, the profile holding the most of them wins.
 */
export async function readBrowserCookies(
  from: string,
  hosts: string[],
): Promise<{ cookies: CdpCookie[]; userAgent: string }> {
  const domains = new Set(hosts.map(siteDomain));
  const cdp = await connectCdp(await resolveCdpEndpoint(from));
  try {
    const { userAgent } = await cdp.send<{ userAgent: string }>("Browser.getVersion");
    const { targetInfos } = await cdp.send<{
      targetInfos: { targetId: string; type: string; url: string; browserContextId?: string }[];
    }>("Target.getTargets");
    const pageOf = new Map<string, { targetId: string; url: string }>();
    for (const t of targetInfos.filter((x) => x.type === "page")) {
      const key = t.browserContextId ?? "";
      const cur = pageOf.get(key);
      if (!cur || (!cur.url.startsWith("http") && t.url.startsWith("http"))) pageOf.set(key, t);
    }
    let best: CdpCookie[] = [];
    for (const page of pageOf.values()) {
      const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
        targetId: page.targetId,
        flatten: true,
      });
      try {
        const { cookies } = await cdp.send<{ cookies: CdpCookie[] }>(
          "Network.getAllCookies",
          {},
          sessionId,
        );
        const mine = cookies.filter((c) => belongsTo(c, domains));
        if (mine.length > best.length) best = mine;
      } finally {
        await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
      }
    }
    if (!best.length)
      throw new McpaError(
        "LOGIN_REQUIRED",
        `${from} has no cookies for ${[...domains].join(", ")}: log in there first`,
      );
    return { cookies: best, userAgent };
  } finally {
    cdp.close();
  }
}
