/**
 * A small local website used by the end-to-end tests: login with a session cookie, a JSON search
 * API, GraphQL, a CSRF-protected write, a per-request signed endpoint, a challenge page and an
 * expiry switch. Control flags are set through POST /__control.
 */
import { createHash, randomBytes } from "node:crypto";

export interface FixtureFlags {
  challenge: boolean;
  /** Changes the search API shape (data.items → data.results), so request replay breaks. */
  drift: boolean;
  /** Write requests are recorded and then never answered. */
  hangWrites: boolean;
  /** A write is applied, then the session ends and the response is 401 (it reached the site). */
  expireAfterWrite: boolean;
  /** API calls get an empty HTTP 429. */
  throttleApi: boolean;
  /** Pages get an empty HTTP 429, which Chrome shows as a failed navigation. */
  throttlePages: boolean;
  /** Cookies /profile sets, with a redirect to itself, before it shows the page. */
  profileCookies: Record<string, string>;
}

interface Note {
  id: string;
  title: string;
  body: string;
}

const SIGN_SECRET = "fixture-signing-secret";

/** A second per-session token that pages keep only in inline script state, as Facebook does. */
const pageTokenOf = (csrf: string) =>
  createHash("sha256").update(`page:${csrf}`).digest("hex").slice(0, 32);

const page = (title: string, body: string, csrf?: string) =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${
      csrf
        ? `<meta name="csrf-token" content="${csrf}"><script>window.__CFG = {"locale":"en","pageToken":"${pageTokenOf(csrf)}"};</script>`
        : ""
    }</head><body>${body}</body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );

const noteLi = (n: Note) =>
  `<li class="note" data-id="${esc(n.id)}"><span class="title">${esc(n.title)}</span> <span class="body">${esc(n.body)}</span></li>`;

export interface Fixture {
  origin: string;
  /** A second origin serving a public JSON API, like a site's separate API host. */
  otherOrigin: string;
  flags: FixtureFlags;
  /** Every write the server accepted, including ones it never answered. */
  writes: Note[];
  notes: Map<string, Note>;
  /** Live session ids (the values of the sid cookie). */
  sessionIds(): string[];
  /** Live CSRF tokens (the csrf-token meta values). */
  csrfTokens(): string[];
  /** Live page tokens (only in inline script state). */
  pageTokens(): string[];
  /** What /products reported, in order: "click:<sku>" for a Buy click, "changed:<mode>" after it re-rendered. */
  events: string[];
  stop(): void;
}

export function startFixture(): Fixture {
  const sessions = new Map<string, { user: string; csrf: string }>();
  const notes = new Map<string, Note>();
  const usedSigs = new Set<string>();
  const writes: Note[] = [];
  const events: string[] = [];
  const flags: FixtureFlags = {
    challenge: false,
    drift: false,
    hangWrites: false,
    expireAfterWrite: false,
    throttleApi: false,
    throttlePages: false,
    profileCookies: {},
  };
  let seq = 0;
  for (const [title, body] of [
    ["Bun is fast", "A JavaScript runtime"],
    ["Bun test runner", "Jest-compatible tests"],
    ["Cooking pasta", "Salt the water"],
  ] as const) {
    const id = `n${++seq}`;
    notes.set(id, { id, title, body });
  }
  const search = (q: string, limit = 10) =>
    [...notes.values()]
      .filter((n) => `${n.title} ${n.body}`.toLowerCase().includes(q.toLowerCase()))
      .slice(0, limit);
  const createNote = (title: string, body: string): Note => {
    const n = { id: `n${++seq}`, title, body };
    notes.set(n.id, n);
    writes.push(n);
    return n;
  };

  const other = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      Response.json({ status: "ok" }, { headers: { "access-control-allow-origin": "*" } }),
  });
  const otherOrigin = `http://127.0.0.1:${other.port}`;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
      const session = sid ? sessions.get(sid) : undefined;
      const isApi = path.startsWith("/api/") || path === "/graphql";

      if (path === "/__control" && req.method === "POST") {
        const body = (await req.json()) as Partial<FixtureFlags> & { expire?: boolean };
        if (body.expire) sessions.clear();
        Object.assign(flags, { ...body, expire: undefined });
        return Response.json(flags);
      }
      if (path === "/challenge")
        return page("Security check", "<h1>We detected unusual activity</h1>");
      if (flags.challenge) {
        return isApi
          ? new Response("We detected unusual activity from your account", { status: 403 })
          : Response.redirect(`${url.origin}/challenge`, 302);
      }
      if (isApi ? flags.throttleApi : flags.throttlePages)
        return new Response(null, { status: 429 });

      if (path === "/login" && req.method === "GET") {
        return page(
          "Sign in",
          `<form method="post" action="/login">
            <label>Username <input name="username" autocomplete="username"></label>
            <label>Password <input name="password" type="password"></label>
            <button type="submit">Sign in</button></form>`,
        );
      }
      if (path === "/login" && req.method === "POST") {
        const form = await req.formData();
        const user = String(form.get("username") ?? "");
        if (!user || form.get("password") !== "pw")
          return page("Sign in", "<p>Wrong username or password</p>");
        const id = randomBytes(24).toString("hex");
        sessions.set(id, { user, csrf: randomBytes(16).toString("hex") });
        return new Response(null, {
          status: 303,
          headers: { location: "/", "set-cookie": `sid=${id}; Path=/; HttpOnly; SameSite=Lax` },
        });
      }

      if (!session) {
        return isApi
          ? Response.json({ error: "unauthorized" }, { status: 401 })
          : Response.redirect(`${url.origin}/login`, 302);
      }

      switch (`${req.method} ${path}`) {
        case "GET /dialog":
          // A scrolling dialog whose button straddles the bottom edge of the viewport, as
          // Facebook's composer does in a short window.
          return page(
            "Dialog",
            `<div style="position:fixed;inset:0;overflow:auto"><div style="height:calc(100vh - 16px)"></div>
             <button id="far" style="height:36px" onclick="document.body.dataset.clicked='yes'">Post</button>
             <div style="height:400px"></div></div>`,
          );
        case "GET /":
          return page(
            "Fixture Notes",
            `<h1>Hello ${esc(session.user)}</h1>
             <form id="live"><input name="q" placeholder="Search notes"><button type="submit">Search</button></form>
             <ul class="live"></ul><div class="detail"></div>
             <a href="/new">New note</a>
             <script>
               document.querySelector("#live").addEventListener("submit", async (ev) => {
                 ev.preventDefault();
                 const q = new FormData(ev.target).get("q");
                 const r = await fetch("/api/notes/search?" + new URLSearchParams({ q, limit: "10" }));
                 const items = (await r.json()).data.items;
                 const ul = document.querySelector("ul.live");
                 ul.replaceChildren(...items.map((n) => Object.assign(document.createElement("li"), { textContent: n.title })));
                 if (items[0]) {
                   const g = await fetch("/graphql", { method: "POST", headers: { "content-type": "application/json" },
                     body: JSON.stringify({ operationName: "NoteById", query: "query NoteById($id: ID!) { note(id: $id) { id title body } }", variables: { id: items[0].id } }) });
                   document.querySelector(".detail").textContent = (await g.json()).data.note.body;
                 }
               });
             </script>`,
            session.csrf,
          );
        case "GET /popup":
          // Like VnExpress's header search: the form opens its results in a new tab.
          return page(
            "Search in a new tab",
            `<form action="/search" target="_blank"><input name="q" placeholder="Find in new tab"><button type="submit">Find</button></form>`,
            session.csrf,
          );
        case "GET /pinned":
          return page(
            "Pinned",
            `<ul class="pinned"></ul><script>
              fetch("/api/notes/pinned?" + new URLSearchParams({ __a: "1" }), { headers: { "x-page-token": window.__CFG.pageToken } })
                .then((r) => r.json())
                .then((j) => { document.querySelector(".pinned").textContent = j.data.items.map((n) => n.title).join(", "); });
            </script>`,
            session.csrf,
          );
        case "GET /elsewhere":
          return page(
            "Status",
            `<p class="s"></p><script>fetch(${JSON.stringify(`${otherOrigin}/v1/status`)}).then((r) => r.json()).then((j) => { document.querySelector(".s").textContent = j.status; });</script>`,
            session.csrf,
          );
        case "GET /products": {
          // A product list in English or Vietnamese whose markup does not change with the
          // language. mode re-renders it `at` ms after load, the ways real lists do: clone (same
          // markup, new nodes), reorder (new nodes, reversed), rotate (a virtualized list reusing
          // its nodes for other items), shift (reused nodes, all new items), remove (one item
          // gone), navigate (the page reloads itself). same=1 gives every Buy button one name.
          // The note box keeps its textarea in a shadow root, as web-component sites do (Reddit).
          const vi = url.searchParams.get("lang") === "vi";
          const n = Number(url.searchParams.get("n") ?? 3);
          const same = url.searchParams.get("same") === "1";
          const L = vi
            ? {
                find: "Tìm sản phẩm",
                go: "Tìm kiếm",
                product: "Sản phẩm",
                buy: "Mua",
                note: "Ghi chú",
              }
            : {
                find: "Search products",
                go: "Search",
                product: "Product",
                buy: "Buy",
                note: "Note",
              };
          const item = (i: number) =>
            `<li data-sku="p${i}"><span class="name">${L.product} ${i}</span> <button type="button" class="buy" data-sku="p${i}">${L.buy}${same ? "" : ` ${i}`}</button></li>`;
          return page(
            "Products",
            `<form action="/search" role="search"><input name="q" placeholder="${L.find}"><button type="submit">${L.go}</button></form>
             <ul class="products">${Array.from({ length: n }, (_, i) => item(i)).join("")}</ul>
             <note-box name="note" style="display: inline-block"></note-box>
             <script>
               const L = ${JSON.stringify({ ...L, same, n })};
               const beacon = (e) => navigator.sendBeacon("/api/events", e);
               customElements.define("note-box", class extends HTMLElement {
                 constructor() {
                   super();
                   const root = this.attachShadow({ mode: "open", delegatesFocus: true });
                   const t = document.createElement("textarea");
                   t.setAttribute("aria-label", L.note);
                   t.style.cssText = "display: block; margin: 0";
                   t.addEventListener("input", () => beacon("note:" + t.value));
                   root.append(t);
                 }
               });
               document.addEventListener("click", (e) => { const b = e.target.closest("button.buy"); if (b) beacon("click:" + b.dataset.sku); });
               const show = (li, i) => {
                 li.dataset.sku = "p" + i;
                 li.querySelector(".name").textContent = L.product + " " + i;
                 const b = li.querySelector("button");
                 b.dataset.sku = "p" + i;
                 b.textContent = L.same ? L.buy : L.buy + " " + i;
               };
               const modes = {
                 clone: (ul) => { ul.innerHTML = ul.innerHTML; },
                 reorder: (ul) => ul.replaceChildren(...[...ul.children].reverse().map((li) => li.cloneNode(true))),
                 rotate: (ul) => [...ul.children].forEach((li, i) => show(li, (i + 1) % L.n)),
                 shift: (ul) => [...ul.children].forEach((li, i) => show(li, i + L.n)),
                 remove: (ul) => ul.children[1].remove(),
                 navigate: () => location.replace(location.pathname + "?lang=" + (${vi} ? "vi" : "en")),
               };
               const p = new URLSearchParams(location.search);
               const mode = p.get("mode");
               if (modes[mode]) setTimeout(() => { beacon("changed:" + mode); modes[mode](document.querySelector("ul.products")); }, Number(p.get("at") ?? 0));
             </script>`,
            session.csrf,
          );
        }
        case "POST /api/events":
          events.push(await req.text());
          return new Response(null, { status: 204 });
        case "GET /api/notes/pinned":
          if (req.headers.get("x-page-token") !== pageTokenOf(session.csrf))
            return Response.json({ error: "bad page token" }, { status: 403 });
          return Response.json({ data: { items: [...notes.values()].slice(0, 2) } });
        case "GET /weather":
          return page(
            "Weather",
            `<p class="w"></p><script>fetch("/api/weather?city=hanoi").then((r) => r.json()).then((j) => { document.querySelector(".w").textContent = j.temperature; });</script>`,
            session.csrf,
          );
        case "GET /api/weather":
          // Like VnExpress's /microservice/weather: a JSON API labelled as JavaScript.
          return new Response(
            JSON.stringify({ city: url.searchParams.get("city"), temperature: "33°" }),
            {
              headers: { "content-type": "application/javascript; charset=utf-8" },
            },
          );
        case "GET /search":
          return page(
            "Search",
            `<ul class="results">${search(url.searchParams.get("q") ?? "")
              .map(noteLi)
              .join("")}</ul>`,
            session.csrf,
          );
        case "GET /signed-search":
          return page(
            "Signed search",
            `<ul class="results"></ul><script>
              (async () => {
                const q = new URLSearchParams(location.search).get("q") ?? "";
                const ts = String(Date.now()) + Math.random();
                const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(${JSON.stringify(SIGN_SECRET)} + q + ts));
                const sig = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
                const r = await fetch("/api/signed/search?" + new URLSearchParams({ q, ts, sig }));
                const j = await r.json();
                const ul = document.querySelector("ul.results");
                ul.innerHTML = j.data.items.map((n) => '<li class="note" data-id="' + n.id + '"><span class="title"></span> <span class="body"></span></li>').join("");
                [...ul.children].forEach((li, i) => { li.querySelector(".title").textContent = j.data.items[i].title; li.querySelector(".body").textContent = j.data.items[i].body; });
                ul.setAttribute("data-ready", "1");
              })();
            </script>`,
            session.csrf,
          );
        case "GET /new":
          return page(
            "New note",
            `<form method="post" action="/new"><input type="hidden" name="csrf" value="${session.csrf}">
              <label>Title <input name="title"></label><label>Body <textarea name="body"></textarea></label>
              <button type="button">Save as draft</button><button type="submit">Save</button></form>`,
            session.csrf,
          );
        case "POST /new": {
          const form = await req.formData();
          if (form.get("csrf") !== session.csrf) return new Response("bad csrf", { status: 403 });
          const n = createNote(String(form.get("title") ?? ""), String(form.get("body") ?? ""));
          return page(
            "Saved",
            `<div data-created-id="${n.id}"><span class="title">${esc(n.title)}</span><span class="body">${esc(n.body)}</span></div>`,
            session.csrf,
          );
        }
        case "GET /profile": {
          // Like many real pages: inline state carrying values from the cookies, and personal data.
          const prefs = (req.headers.get("cookie") ?? "")
            .split(/;\s*/)
            .filter((c) => c && !c.startsWith("sid="));
          const unset = Object.entries(flags.profileCookies)
            .map(([k, v]) => `${k}=${v}`)
            .filter((c) => !prefs.includes(c));
          if (unset.length) {
            const headers = new Headers({ location: path });
            for (const c of unset) headers.append("set-cookie", `${c}; Path=/`);
            return new Response(null, { status: 302, headers });
          }
          return page(
            "Profile",
            `<script>window.__state = ${JSON.stringify({ prefs })};</script>
             <p class="me">Signed in as ${esc(session.user)}. Contact: ${esc(session.user)}.smith@example.com, +1 (415) 555-0134. Last order 123456789.</p>`,
            session.csrf,
          );
        }
        case "GET /api/me":
          return Response.json({ user: { name: session.user } });
        case "GET /api/notes/search": {
          const items = search(
            url.searchParams.get("q") ?? "",
            Number(url.searchParams.get("limit") ?? 10),
          );
          return Response.json(flags.drift ? { data: { results: items } } : { data: { items } });
        }
        case "GET /api/signed/search": {
          const q = url.searchParams.get("q") ?? "";
          const ts = url.searchParams.get("ts") ?? "";
          const sig = url.searchParams.get("sig") ?? "";
          const want = createHash("sha256")
            .update(SIGN_SECRET + q + ts)
            .digest("hex");
          if (sig !== want || usedSigs.has(sig))
            return Response.json({ error: "bad signature" }, { status: 403 });
          usedSigs.add(sig);
          return Response.json({ data: { items: search(q) } });
        }
        case "POST /graphql": {
          const body = (await req.json()) as { variables?: { id?: string } };
          return Response.json({ data: { note: notes.get(body.variables?.id ?? "") ?? null } });
        }
        case "POST /api/notes": {
          if (req.headers.get("x-csrf-token") !== session.csrf)
            return Response.json({ error: "csrf" }, { status: 403 });
          const body = (await req.json()) as { title?: string; body?: string };
          const n = createNote(body.title ?? "", body.body ?? "");
          if (flags.hangWrites) await new Promise(() => {});
          if (flags.expireAfterWrite) {
            sessions.clear();
            return Response.json({ error: "unauthorized" }, { status: 401 });
          }
          return Response.json({ note: n }, { status: 201 });
        }
      }
      const del = /^\/api\/notes\/([^/]+)$/.exec(path);
      if (del && req.method === "DELETE") {
        if (req.headers.get("x-csrf-token") !== session.csrf)
          return Response.json({ error: "csrf" }, { status: 403 });
        return Response.json({ deleted: notes.delete(decodeURIComponent(del[1] as string)) });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    otherOrigin,
    flags,
    writes,
    notes,
    sessionIds: () => [...sessions.keys()],
    csrfTokens: () => [...sessions.values()].map((s) => s.csrf),
    pageTokens: () => [...sessions.values()].map((s) => pageTokenOf(s.csrf)),
    events,
    stop: () => {
      server.stop(true);
      other.stop(true);
    },
  };
}
