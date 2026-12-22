/**
 * Functions that run inside the page, sent as source text. Each is a JavaScript function
 * expression; element functions get the element as `this`.
 */

/** The first element for a `find` locator other than role, or null. */
export const LOCATE: Record<string, string> = {
  css: `(v) => v.startsWith("xpath=")
    ? document.evaluate(v.slice(6), document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue
    : document.querySelector(v)`,
  // A <label>'s control, then aria-label, then aria-labelledby.
  label: `(v, exact) => {
    const is = (s) => !!s && (exact ? s.trim() === v : s.includes(v));
    const label = [...document.querySelectorAll("label")].find((l) => is(l.textContent));
    if (label) {
      const id = label.getAttribute("for");
      const target = id ? document.getElementById(id) : label.querySelector("input,select,textarea");
      if (target) return target;
    }
    const named = [...document.querySelectorAll("[aria-label]")].find((e) => is(e.getAttribute("aria-label")));
    if (named) return named;
    return [...document.querySelectorAll("[aria-labelledby]")].find((e) =>
      is(e.getAttribute("aria-labelledby").split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ")),
    ) ?? null;
  }`,
  placeholder: `(v) => {
    const q = JSON.stringify(v);
    return document.querySelector("input[placeholder=" + q + "], textarea[placeholder=" + q + "]");
  }`,
  testid: `(v) => document.querySelector("[data-testid=" + JSON.stringify(v) + "]")`,
  text: `(v, exact) => {
    for (const e of document.querySelectorAll("*"))
      if (e.children.length === 0 && (exact ? e.textContent.trim() === v : e.textContent.includes(v))) return e;
    return null;
  }`,
  /** Roles the accessibility tree leaves out or merges: matched on the attribute itself. */
  roleAttribute: `(v, exact, name) => {
    const norm = (s) => (s ?? "").replace(/\\s+/g, " ").trim();
    return [...document.querySelectorAll("[role]")].find((e) => {
      if (e.getAttribute("role").trim().toLowerCase() !== v.toLowerCase()) return false;
      if (name === null) return true;
      const own = norm(e.getAttribute("aria-label") || e.textContent);
      return exact ? own === norm(name) : own.toLowerCase().includes(norm(name).toLowerCase());
    }) ?? null;
  }`,
};

/**
 * Where to click an element: its centre once it is in view, or why a click there would not reach
 * it. A hit on its ancestor, its descendant or its label counts as reaching it.
 */
export const CLICK_POINT = `function () {
  const el = this;
  if (!el.isConnected) return { gone: true };
  const at = () => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, empty: r.width === 0 || r.height === 0 };
  };
  const inView = (p) => p.x >= 0 && p.y >= 0 && p.x < innerWidth && p.y < innerHeight;
  let p = at();
  if (!inView(p)) {
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    p = at();
  }
  if (p.empty) return { blocker: "nothing: it has no size" };
  let doc = el.getRootNode();
  if (!doc.elementFromPoint) doc = document;
  let hit = doc.elementFromPoint(p.x, p.y);
  if (!hit) return inView(p) ? p : { blocker: "nothing: it is outside the visible page" };
  const up = (n) => n.parentNode || n.host || null;
  const holds = (a, b) => { for (let n = b; n; n = up(n)) if (n === a) return true; return false; };
  if (holds(el, hit) || holds(hit, el)) return p;
  const hitLabel = hit.closest("label");
  if (hitLabel && (hitLabel.control === el || hitLabel.contains(el))) return p;
  const label = el.closest("label");
  if (label && label.contains(hit)) return p;
  let blocker = hit.tagName.toLowerCase();
  if (hit.id) blocker += "#" + hit.id;
  else if (typeof hit.className === "string" && hit.className.trim())
    blocker += "." + hit.className.trim().split(/\\s+/).slice(0, 2).join(".");
  return { ...p, blocker };
}`;

export const VISIBLE = `(v) => {
  const e = document.querySelector(v);
  if (!e) return false;
  const r = e.getBoundingClientRect(), s = getComputedStyle(e);
  return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
}`;

export const CLEAR = `function () {
  this.focus();
  if (this.select) this.select();
  this.value = "";
  this.dispatchEvent(new Event("input", { bubbles: true }));
}`;

export const SELECT_OPTION = `function (want) {
  const options = [...(this.options ?? [])];
  let matched = 0;
  for (const o of options) {
    o.selected = o.value === want || o.textContent.trim() === want;
    if (o.selected) matched++;
  }
  if (!matched)
    return "no option matched " + JSON.stringify(want) + "; available: " + options.map((o) => o.value + " (" + o.textContent.trim() + ")").join(", ");
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return null;
}`;

export const READ_STORAGE = `(() => {
  const all = (s) => Object.keys(s).map((name) => ({ name, value: s.getItem(name) }));
  return { origin: location.origin, localStorage: all(localStorage), sessionStorage: all(sessionStorage) };
})()`;

export const WRITE_STORAGE = `(local, session) => {
  for (const { name, value } of local) localStorage.setItem(name, value);
  for (const { name, value } of session) sessionStorage.setItem(name, value);
}`;
