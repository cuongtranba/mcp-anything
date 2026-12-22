import { chmod, mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { readBrowserCookies } from "../auth/import.ts";
import { STEALTH_ARGS } from "../auth/sessions.ts";
import { McpaError } from "../errors.ts";
import type { Locator } from "../manifest/schema.ts";
import type { Runtime } from "../runtime.ts";
import {
  buildCatalog,
  type Catalog,
  type CatalogEndpoint,
  type HarEntry,
  type ProbeAction,
  summarize,
} from "./catalog.ts";

export interface ProbeState {
  site: string;
  session: string;
  url: string;
  origins: string[];
  actions: ProbeAction[];
  captureId: string;
  dir: string;
  /** A headed probe records from the first builder_act, so a login typed before it is never captured. */
  recording: boolean;
  /** Refs of the last snapshot, with their role and accessible name. */
  refs: Record<string, { role?: string; name?: string }>;
}

export type ActTarget = Locator | { ref: string };

export interface ActInput {
  action: "open" | "click" | "fill" | "type" | "press" | "scroll" | "wait" | "snapshot" | "back";
  url?: string;
  target?: ActTarget;
  value?: string;
  key?: string;
  direction?: "up" | "down";
  px?: number;
  ms?: number;
  text?: string;
}

/** A CSS selector that addresses an element without its text, so it survives another UI language. */
export interface ActLocator {
  css: string;
  /** Built from the element's position under an ancestor: breaks when the layout changes. */
  positional?: true;
}

const RAW_MAX_AGE_MS = 24 * 3_600_000;
const SNAPSHOT_MAX = 8000;

function describe(t: ActTarget | undefined): string {
  if (!t) return "";
  if ("ref" in t) return t.ref;
  const [k, v] = Object.entries(t)[0] as [string, string];
  return "role" in t && t.name ? `${t.role} "${t.name}"` : `${k} "${v}"`;
}

/** Probe sessions: a logged-in browser the host agent drives while a HAR records the traffic. */
export class Probes {
  private readonly active = new Map<string, ProbeState>();
  /** Origins and start URL of the last probe per site, so trials work after the probe stopped. */
  private readonly recent = new Map<string, { url: string; origins: string[] }>();

  constructor(private readonly rt: Runtime) {}

  get(site: string): ProbeState | undefined {
    return this.active.get(site);
  }

  /** Where a site was last probed (running or stopped). */
  context(site: string): { url: string; origins: string[] } | undefined {
    return this.active.get(site) ?? this.recent.get(site);
  }

  async start(o: {
    site: string;
    url: string;
    origins?: string[];
    headed?: boolean;
    /** Seed the probe with the site's cookies from a browser the user is signed in to. */
    importFrom?: string;
  }) {
    const known = this.rt.store.get(o.site)?.manifest;
    const origins = [
      ...new Set(
        [new URL(o.url).origin, ...(o.origins ?? []), ...(known?.site.origins ?? [])].map(
          (x) => new URL(x).origin,
        ),
      ),
    ];
    const session = `mcpa-probe-${o.site}`;
    const b = this.rt.probeBrowser;
    await b.close(session);
    const profile = await this.rt.sessions.profile(o.site);
    const imported = o.importFrom
      ? await readBrowserCookies(
          o.importFrom,
          origins.map((x) => new URL(x).hostname),
        )
      : undefined;
    const state =
      !imported && (await this.rt.sessions.hasState(o.site))
        ? this.rt.sessions.encryptedStateFile(o.site)
        : undefined;
    const userAgent =
      imported?.userAgent ??
      profile.userAgent ??
      (o.headed ? undefined : await this.rt.sessions.headlessUserAgent());
    b.setLaunch(session, {
      headed: o.headed ?? false,
      args: STEALTH_ARGS,
      ...(state ? { state } : {}),
      ...(userAgent ? { userAgent } : {}),
    });
    await b.cmd(session, ["open", "about:blank"]);
    if (imported) await b.setCookies(session, imported.cookies);
    const recording = !o.headed;
    if (recording) await b.cmd(session, ["network", "har", "start"]);
    const captureId = `${o.site}/${new Date().toISOString().replace(/[:.]/g, "-")}`;
    const dir = join(this.rt.paths.captures, captureId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const st: ProbeState = {
      site: o.site,
      session,
      url: o.url,
      origins,
      actions: [],
      captureId,
      dir,
      recording,
      refs: {},
    };
    this.active.set(o.site, st);
    const opened = await this.navigate(st, { action: "open", url: o.url });
    const webmcpTools = await this.webmcp(session);
    return {
      captureId,
      origins,
      loggedInState: Boolean(state),
      ...(imported ? { importedCookies: imported.cookies.length } : {}),
      ...opened,
      webmcpTools,
    };
  }

  async act(
    site: string,
    a: ActInput,
  ): Promise<{ url: string; snapshot: string; locator?: ActLocator }> {
    const st = this.require(site);
    if (!st.recording) {
      await this.rt.probeBrowser.cmd(st.session, ["network", "har", "start"]);
      st.recording = true;
    }
    return this.navigate(st, a);
  }

  private async navigate(
    st: ProbeState,
    a: ActInput,
  ): Promise<{ url: string; snapshot: string; locator?: ActLocator }> {
    const b = this.rt.probeBrowser;
    const s = st.session;
    // Names and text follow the account's language; hand back a selector that does not, taken
    // before the action, which may navigate away from the element. A ref is also checked against
    // the name it had in the snapshot, since a list that reuses its nodes keeps the ref on a node
    // that shows another item by now.
    const seen =
      a.target && ["click", "fill", "type"].includes(a.action)
        ? await this.inspect(st, a.target)
        : {};
    const t = seen.target ?? a.target;
    const locator = seen.locator;
    const targetArgs = (verb: string, ...values: string[]): string[] => {
      if (!t) throw new McpaError("INPUT_INVALID", `${a.action} needs a target`);
      if ("ref" in t) return [verb, t.ref, ...values];
      if ("css" in t) return [verb, t.css, ...values];
      if ("role" in t)
        return [
          "find",
          "role",
          t.role,
          verb,
          ...values,
          ...(t.name ? ["--name", t.name] : []),
          ...(t.exact ? ["--exact"] : []),
        ];
      const [kind, v] = Object.entries(t)[0] as [string, string];
      return ["find", kind, v, verb, ...values];
    };
    const typed = a.action === "fill" || a.action === "type" ? a.value : undefined;
    const tabsBefore = a.action === "open" ? undefined : await this.tabs(s);
    st.actions.push({
      at: Date.now(),
      label: [a.action, a.action === "open" ? a.url : describe(t), a.key].filter(Boolean).join(" "),
      ...(typed ? { typed } : {}),
    });
    switch (a.action) {
      case "open": {
        if (!a.url) throw new McpaError("INPUT_INVALID", "open needs a url");
        const origin = new URL(a.url).origin;
        if (!st.origins.includes(origin))
          throw new McpaError(
            "INPUT_INVALID",
            `${origin} is outside this probe's origins (${st.origins.join(", ")})`,
          );
        await b.cmd(s, ["open", a.url]);
        break;
      }
      case "click":
        await b.cmd(s, targetArgs("click"));
        break;
      case "fill":
        await b.cmd(s, targetArgs("fill", a.value ?? ""));
        break;
      case "type":
        // `find` has no type action: focus a located element by clicking it, then send keystrokes.
        if (t && !("ref" in t) && !("css" in t)) {
          await b.cmd(s, targetArgs("click"));
          await b.cmd(s, ["keyboard", "type", a.value ?? ""]);
        } else await b.cmd(s, targetArgs("type", a.value ?? ""));
        break;
      case "press":
        await b.cmd(s, ["press", a.key ?? "Enter"]);
        break;
      case "scroll":
        await b.cmd(s, ["scroll", a.direction ?? "down", String(a.px ?? 600)]);
        break;
      case "wait":
        if (a.text) await b.cmd(s, ["wait", "--text", a.text]);
        else if (t && "css" in t) await b.cmd(s, ["wait", t.css]);
        else await b.cmd(s, ["wait", String(Math.min(a.ms ?? 1000, 15_000))]);
        break;
      case "back":
        await b.cmd(s, ["back"]);
        break;
      case "snapshot":
        break;
      default:
        throw new McpaError("INPUT_INVALID", `unknown action ${String(a.action)}`);
    }
    await b.cmd(s, ["wait", "--load", "networkidle"], { timeoutMs: 15_000 }).catch(() => undefined);
    if (tabsBefore && st.recording) await this.recordNewTab(st, tabsBefore);
    const snap = await b.cmd<{ snapshot?: string; refs?: ProbeState["refs"] }>(s, [
      "snapshot",
      "-i",
      "-c",
    ]);
    st.refs = snap.refs ?? {};
    const text = snap.snapshot ?? "";
    return {
      url: await b.url(s),
      snapshot: text.length > SNAPSHOT_MAX ? `${text.slice(0, SNAPSHOT_MAX)}\n… (truncated)` : text,
      ...(locator ? { locator } : {}),
    };
  }

  /**
   * Look at an action's element before acting: its language-neutral CSS locator, and for a ref,
   * whether it still shows the name the last snapshot gave it. A role, label, placeholder or text
   * target is matched to one ref of the last snapshot by its accessible name; the ref's box then
   * finds the element in the page, where LOCATOR_JS reads it. A ref whose node now shows another
   * name is re-resolved by that name when exactly one element on the page has it (target), and
   * refused otherwise, so the action never lands on another item. Lookup failures leave the
   * action as it was: agent-browser still resolves the target and checks it can act on it.
   */
  private async inspect(
    st: ProbeState,
    t: ActTarget,
  ): Promise<{ locator?: ActLocator; target?: ActTarget }> {
    if ("css" in t || "testid" in t) return {};
    let ref: string | undefined;
    if ("ref" in t) ref = t.ref.replace(/^@/, "");
    else {
      const role = "role" in t ? t.role.toLowerCase() : undefined;
      const raw = "role" in t ? (t.name ?? "") : (Object.values(t)[0] as string);
      const want = raw.toLowerCase();
      const exact = "exact" in t && t.exact === true;
      const hits = Object.entries(st.refs).filter(([, r]) => {
        if (role && r.role?.toLowerCase() !== role) return false;
        const name = (r.name ?? "").toLowerCase();
        return exact ? name === want : name.includes(want);
      });
      if (hits.length !== 1) return {};
      ref = hits[0]?.[0];
    }
    if (!ref) return {};
    const named = "ref" in t ? st.refs[ref] : undefined;
    const want = named?.name?.trim() ? named.name : undefined;
    const b = this.rt.probeBrowser;
    let r: LocatorResult | undefined;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const box = await b.cmd<{ x: number; y: number; width: number; height: number }>(
          st.session,
          ["get", "box", `@${ref}`],
        );
        const at = { x: box.x, y: box.y, width: box.width, height: box.height };
        r = await b.evaluate<LocatorResult>(
          st.session,
          `(${LOCATOR_JS})(${JSON.stringify(at)}, ${JSON.stringify(want ?? null)})`,
        );
        if (!r?.offscreen) break;
        await b.cmd(st.session, ["scrollintoview", `@${ref}`]);
      }
    } catch {
      return {};
    }
    const locator = r?.css
      ? { css: r.css, ...(r.positional ? { positional: true as const } : {}) }
      : undefined;
    if (!r?.renamed || !named?.role || !want) return locator ? { locator } : {};
    const was = `@${ref} was ${named.role} "${want}" in the last snapshot, and its element now shows another item`;
    if (r.matches === 1)
      return {
        ...(locator ? { locator } : {}),
        target: { role: named.role, name: want, exact: true },
      };
    throw new McpaError(
      "INPUT_INVALID",
      r.matches === 0
        ? `${was}; no element named "${want}" is on the page any more. Take a new snapshot.`
        : `${was}; ${r.matches} elements are named "${want}", so it is ambiguous. Take a new snapshot and pick one, or use a css target.`,
    );
  }

  private async tabs(session: string): Promise<{ tabId: string; active: boolean; url: string }[]> {
    const d = await this.rt.probeBrowser.cmd<{
      tabs?: { tabId: string; active: boolean; url: string }[];
    }>(session, ["tab", "list"]);
    return d.tabs ?? [];
  }

  /**
   * agent-browser's HAR misses the first load of a tab that an action opens (a target=_blank form
   * or link, window.open): the page and its first requests never reach the catalogue. Recording
   * covers the new tab once it is active, so open its URL again there. Only on the site's origins,
   * and as a GET, so a form that posted into the new tab is not sent twice.
   */
  private async recordNewTab(st: ProbeState, before: { tabId: string }[]): Promise<void> {
    const tab = (await this.tabs(st.session)).find(
      (t) => t.active && !before.some((x) => x.tabId === t.tabId),
    );
    if (!tab || !URL.canParse(tab.url) || !st.origins.includes(new URL(tab.url).origin)) return;
    const b = this.rt.probeBrowser;
    await b.cmd(st.session, ["open", tab.url]);
    await b
      .cmd(st.session, ["wait", "--load", "networkidle"], { timeoutMs: 15_000 })
      .catch(() => undefined);
  }

  /** Stop recording, build the redacted catalogue, optionally keep the probe's login as the site's state. */
  async stop(site: string, o: { saveLogin?: boolean; keepRaw?: boolean } = {}) {
    const st = this.require(site);
    const b = this.rt.probeBrowser;
    const raw = join(st.dir, "raw.har");
    try {
      let entries: HarEntry[] = [];
      if (st.recording) {
        await b.cmd(st.session, ["network", "har", "stop", raw]);
        await chmod(raw, 0o600).catch(() => undefined);
        entries = ((await Bun.file(raw).json()) as { log: { entries: HarEntry[] } }).log.entries;
      }
      const cookies = (
        await b.cmd<{ cookies: { name: string; value: string }[] }>(st.session, ["cookies"])
      ).cookies;
      const metas = await b.evaluate<{ name: string; content: string }[]>(
        st.session,
        `[...document.querySelectorAll("meta[name][content]")].map((m) => ({ name: m.getAttribute("name"), content: m.getAttribute("content") }))`,
      );
      const page = await b
        .evaluate<string>(st.session, "document.documentElement.outerHTML")
        .catch(() => undefined);
      const profile = await this.rt.sessions.profile(site);
      const account = Object.values(profile.account ?? {}).filter(
        (v): v is string => typeof v === "string",
      );
      const catalog = buildCatalog({
        captureId: st.captureId,
        site,
        origins: st.origins,
        entries,
        actions: st.actions,
        cookies,
        metas: metas ?? [],
        pages: page ? [page] : [],
        webmcpTools: await this.webmcp(st.session),
        redact: { account },
      });
      await Bun.write(join(st.dir, "catalog.json"), `${JSON.stringify(catalog, null, 2)}\n`);
      if (o.saveLogin) {
        const ua = await b.evaluate<string>(st.session, "navigator.userAgent");
        await this.rt.sessions.adoptLogin(site, st.session, ua, profile.account, b);
      }
      return summarize(catalog);
    } finally {
      if (!o.keepRaw) await rm(raw, { force: true });
      await b.close(st.session);
      this.active.delete(site);
      this.recent.set(site, { url: st.url, origins: st.origins });
    }
  }

  async endpoint(captureId: string, endpointId: string): Promise<CatalogEndpoint> {
    if (captureId.includes("..")) throw new McpaError("INPUT_INVALID", "bad captureId");
    const f = Bun.file(join(this.rt.paths.captures, captureId, "catalog.json"));
    if (!(await f.exists())) throw new McpaError("NOT_FOUND", `no capture ${captureId}`);
    const cat = (await f.json()) as Catalog;
    const e = cat.endpoints.find((x) => x.id === endpointId);
    if (!e) throw new McpaError("NOT_FOUND", `no endpoint ${endpointId} in ${captureId}`);
    return e;
  }

  /** Delete raw HAR files older than a day (kept only with keepRaw). */
  async sweep(): Promise<void> {
    const root = this.rt.paths.captures;
    for (const site of await readdir(root).catch(() => [])) {
      for (const cap of await readdir(join(root, site)).catch(() => [])) {
        const raw = join(root, site, cap, "raw.har");
        const s = await stat(raw).catch(() => undefined);
        if (s && Date.now() - s.mtimeMs > RAW_MAX_AGE_MS) await rm(raw, { force: true });
      }
    }
  }

  async closeAll(): Promise<void> {
    for (const st of this.active.values()) await this.rt.probeBrowser.close(st.session);
    this.active.clear();
  }

  private require(site: string): ProbeState {
    const st = this.active.get(site);
    if (!st)
      throw new McpaError(
        "NOT_FOUND",
        `no probe running for ${site}; call builder_probe_start first`,
      );
    return st;
  }

  private async webmcp(session: string): Promise<Catalog["webmcpTools"]> {
    try {
      const data = await this.rt.probeBrowser.cmd<{
        tools?: {
          name: string;
          description?: string;
          inputSchema?: unknown;
          annotations?: { readOnlyHint?: boolean };
        }[];
      }>(session, ["webmcp", "list"]);
      return (data.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description ?? "",
        inputSchema: t.inputSchema ?? {},
        readOnly: t.annotations?.readOnlyHint === true,
      }));
    } catch {
      return [];
    }
  }
}

interface LocatorResult {
  css?: string;
  positional?: boolean;
  offscreen?: boolean;
  /** The element at the ref's box no longer has the snapshot's name; matches counts those that do. */
  renamed?: boolean;
  matches?: number;
}

/**
 * Page script: the element whose box this is, and the shortest unique CSS selector for it built
 * only from attributes that do not change with the UI language (test ids, id, name, type, role,
 * form action, classes without digits), never from aria-label, title, placeholder, alt or text.
 * Values with ':' or three digits are left out: generated ids and hashed classes change per build
 * and may carry account ids. Falls back to a positional path under the nearest stable ancestor.
 *
 * With want (the ref's name in the snapshot), it first checks that the element still has that
 * name among the sources an accessible name comes from (aria-label, aria-labelledby, labels,
 * placeholder, title, alt, a button's value, text). When it does not, it counts the interactive
 * elements that do, and builds the selector for the one that does when there is exactly one.
 * Both look inside open shadow roots. A CSS target cannot, so for an element inside one the
 * selector names its outermost shadow host.
 */
const LOCATOR_JS = `(box, want) => {
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  if (cx < 0 || cy < 0 || cx >= innerWidth || cy >= innerHeight) return { offscreen: true };
  const off = (e) => {
    const r = e.getBoundingClientRect();
    return Math.abs(r.x - box.x) + Math.abs(r.y - box.y) + Math.abs(r.width - box.width) + Math.abs(r.height - box.height);
  };
  const ACTIVE = "a,button,input,select,textarea,summary,[role],[tabindex],[contenteditable]";
  // agent-browser's refs, boxes and names reach into open shadow roots; document queries stop at
  // a shadow host. Look inside each host at the point (innermost first), and search every root.
  const roots = new Set();
  const atPoint = (root) => {
    roots.add(root);
    return root.elementsFromPoint(cx, cy).flatMap((e) => (e.shadowRoot && !roots.has(e.shadowRoot) ? [...atPoint(e.shadowRoot), e] : [e]));
  };
  const all = (sel, root = document, out = []) => {
    out.push(...root.querySelectorAll(sel));
    for (const h of root.querySelectorAll("*")) if (h.shadowRoot) all(sel, h.shadowRoot, out);
    return out;
  };
  const hits = [...new Set(atPoint(document))].filter((e) => off(e) <= 4);
  let el = hits.find((e) => e.matches(ACTIVE + ",label")) ?? hits[0];
  if (!el) return {};
  const norm = (v) => (v ?? "").replace(/\\s+/g, " ").trim().toLowerCase();
  const names = (e) => [
    e.getAttribute("aria-label"),
    (e.getAttribute("aria-labelledby") ?? "").split(/\\s+/).map((id) => e.getRootNode().getElementById?.(id)?.textContent ?? "").join(" "),
    ...[...(e.labels ?? [])].map((l) => l.innerText),
    e.getAttribute("placeholder"),
    e.getAttribute("aria-placeholder"),
    e.getAttribute("title"),
    e.getAttribute("alt"),
    ["submit", "button", "reset"].includes(e.type) ? e.value : "",
    e.innerText,
    e.textContent,
    [...e.querySelectorAll("img[alt],[aria-label]")].map((x) => x.getAttribute("alt") ?? x.getAttribute("aria-label")).join(" "),
  ].map(norm);
  const extra = {};
  if (want !== null && !names(el).includes(norm(want))) {
    const same = all(ACTIVE).filter((e) => names(e).includes(norm(want)));
    extra.renamed = true;
    extra.matches = same.length;
    if (same.length !== 1) return extra;
    el = same[0];
  }
  // A CSS target cannot reach into a shadow root either: name the outermost host, which a click
  // at its position or a fill through its focus reaches.
  while (el.getRootNode() instanceof ShadowRoot) el = el.getRootNode().host;
  const ATTRS = ["data-testid", "data-test", "data-test-id", "data-qa", "data-cy", "id", "name", "type", "role", "for", "autocomplete", "inputmode", "enterkeyhint", "action", "method"];
  const LANDMARKS = ["header", "nav", "main", "footer", "aside", "form", "dialog", "search"];
  const stable = (v) => !!v && v.length <= 40 && !/[\\s:]/.test(v) && (v.match(/\\d/g) ?? []).length < 3;
  const q = (v) => "'" + v.replace(/['\\\\]/g, "\\\\$&") + "'";
  const parts = (e) => {
    const out = [];
    for (const a of ATTRS) {
      const v = e.getAttribute(a);
      if (v !== null && stable(v)) out.push(a === "id" ? "#" + CSS.escape(v) : "[" + a + "=" + q(v) + "]");
    }
    for (const c of e.classList) if (stable(c) && !/\\d/.test(c)) out.push("." + CSS.escape(c));
    return out.slice(0, 8).map((p) => e.localName + p);
  };
  const unique = (sel) => {
    try {
      const m = document.querySelectorAll(sel);
      return m.length === 1 && m[0] === el;
    } catch {
      return false;
    }
  };
  const one = parts(el);
  const mine = one.slice();
  for (let i = 0; i < one.length; i++) for (let j = i + 1; j < one.length; j++) mine.push(one[i] + one[j].slice(el.localName.length));
  for (const s of mine) if (unique(s)) return { ...extra, css: s };
  const anchors = (a) => parts(a).concat(LANDMARKS.includes(a.localName) ? [a.localName] : []);
  for (let a = el.parentElement, d = 0; a && a !== document.body && d < 6; a = a.parentElement, d++)
    for (const x of anchors(a)) for (const s of mine.concat(el.localName)) if (unique(x + " " + s)) return { ...extra, css: x + " " + s };
  const path = [];
  for (let e = el, d = 0; e.parentElement && d < 8; e = e.parentElement, d++) {
    const same = [...e.parentElement.children].filter((c) => c.localName === e.localName);
    path.unshift(same.length > 1 ? e.localName + ":nth-of-type(" + (same.indexOf(e) + 1) + ")" : e.localName);
    const a = e.parentElement;
    for (const x of a === document.body ? ["body"] : anchors(a)) {
      const s = x + " > " + path.join(" > ");
      if (unique(s)) return { ...extra, css: s, positional: true };
    }
  }
  return extra;
}`;
