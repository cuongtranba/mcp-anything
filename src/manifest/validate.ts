import Ajv from "ajv";
import type { z } from "zod";
import { looksSecret, SECRETISH_RUN } from "../util/entropy.ts";
import {
  type Locator,
  Manifest,
  type RequestSpec,
  type Strategy,
  type ToolSpec,
  type UiStep,
} from "./schema.ts";
import { checkPath } from "./select.ts";
import { collectPlaceholders, placeholders, splitOrigin } from "./template.ts";

export interface Issue {
  /** Where the problem is, e.g. tools[0].strategies[1].request.url */
  path: string;
  code: string;
  message: string;
}

export interface ValidateOptions {
  /** Live secret values (cookies, tokens) that must not appear anywhere in the manifest. */
  knownSecrets?: string[];
}

/**
 * issues block a manifest; warnings do not. A warning marks a UI step that finds its element by
 * text in the page's language, which breaks for an account that sees the site in another one.
 */
export type ValidateResult =
  | { ok: true; manifest: Manifest; issues: []; warnings: Issue[] }
  | { ok: false; manifest?: undefined; issues: Issue[]; warnings: Issue[] };

const SECRET_NAME = /cookie|authorization|token|csrf|xsrf|session|secret|passw|api[-_]?key|sig/i;
/** Keys whose literal values are identifiers, not secrets (persisted-query hashes, doc ids). */
export const NOT_SECRET_KEY = /hash|doc_?id|query_?id|operation|friendly_name/i;
const FORBIDDEN_JS: [RegExp, string][] = [
  [/\bfetch\s*\(/, "fetch("],
  [/XMLHttpRequest/, "XMLHttpRequest"],
  [/\bWebSocket\b/, "WebSocket"],
  [/\bEventSource\b/, "EventSource"],
  [/sendBeacon/, "sendBeacon"],
  [/\bimport\s*\(/, "import("],
  [/document\s*\.\s*cookie/, "document.cookie"],
  [/\blocalStorage\b/, "localStorage"],
  [/\bsessionStorage\b/, "sessionStorage"],
  [/\bindexedDB\b/, "indexedDB"],
  [/postMessage/, "postMessage"],
  [/new\s+Image\b/, "new Image"],
];

const ajv = new Ajv({ strict: false, allErrors: true });

function zodPath(path: readonly PropertyKey[]): string {
  return path
    .map((p, i) => (typeof p === "number" ? `[${p}]` : i === 0 ? String(p) : `.${String(p)}`))
    .join("");
}

function originOf(url: string): string | undefined {
  try {
    return new URL(splitOrigin(url).origin).origin;
  } catch {
    return undefined;
  }
}

/** Validate a manifest: shape, origins, placeholders, evals, secrets and page-script tripwires. */
export function validateManifest(input: unknown, opts: ValidateOptions = {}): ValidateResult {
  const parsed = Manifest.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: (parsed.error as z.ZodError).issues.map((i) => ({
        path: zodPath(i.path),
        code: "schema",
        message: i.message,
      })),
      warnings: [],
    };
  }
  const m = parsed.data;
  const issues: Issue[] = [];
  const add = (path: string, code: string, message: string) => issues.push({ path, code, message });
  const warnings: Issue[] = [];
  const warn = (path: string, code: string, message: string) =>
    warnings.push({ path, code, message });

  const origins = new Set(m.site.origins.map((o) => new URL(o).origin));
  const openOrigins = new Set(origins);
  if (m.auth) openOrigins.add(new URL(m.auth.loginUrl).origin);
  if (!origins.has(new URL(m.site.startUrl).origin))
    add("site.startUrl", "origin", "startUrl must be on one of site.origins");

  const tokenNames = new Set(Object.keys(m.tokens));
  const checkRequest = (r: RequestSpec, path: string, allowed: (name: string) => boolean) => {
    const o = originOf(r.url);
    if (!o)
      add(
        `${path}.url`,
        "url",
        "request url must be an absolute http(s) URL with a literal origin",
      );
    else if (!origins.has(o)) add(`${path}.url`, "origin", `${o} is not in site.origins`);
    for (const name of collectPlaceholders(r)) {
      if (!allowed(name)) add(path, "placeholder", `unknown placeholder {{${name}}}`);
    }
    for (const [h, v] of Object.entries(r.headers ?? {})) {
      if (SECRET_NAME.test(h) && !placeholders(v).some((p) => p.startsWith("tokens.")))
        add(
          `${path}.headers.${h}`,
          "secret",
          `header "${h}" must take its value from {{tokens.*}}, not a literal`,
        );
    }
    lintLiterals(r, path, add);
  };
  const noPlaceholders = () => false;
  const tokenOnly = (n: string) => n.startsWith("tokens.") && tokenNames.has(n.slice(7));

  for (const [name, t] of Object.entries(m.tokens)) {
    const path = `tokens.${name}`;
    if (t.from === "request") {
      checkRequest(t.request, `${path}.request`, noPlaceholders);
      pathCheck(t.select, `${path}.select`, add);
    }
    if (t.from === "eval") lintJs(t.js, `${path}.js`, add);
    if (t.from === "regex") regexCheck(t.pattern, `${path}.pattern`, add);
  }
  if (m.auth) {
    const c = m.auth.check;
    if ("request" in c) {
      checkRequest(c.request, "auth.check.request", noPlaceholders);
      pathCheck(c.select, "auth.check.select", add);
      for (const [k, p] of Object.entries(c.account ?? {}))
        pathCheck(p, `auth.check.account.${k}`, add);
    } else {
      lintJs(c.js, "auth.check.js", add);
      if (c.url && !openOrigins.has(originOf(c.url) ?? ""))
        add("auth.check.url", "origin", "not an allowed origin");
    }
  }

  const toolNames = new Set<string>();
  const cleanupTargets = new Set<string>();
  for (const t of m.tools)
    for (const e of t.evals) if (e.cleanup) cleanupTargets.add(e.cleanup.tool);

  m.tools.forEach((tool, ti) => {
    const tp = `tools[${ti}]`;
    if (toolNames.has(tool.name))
      add(`${tp}.name`, "duplicate", `duplicate tool name "${tool.name}"`);
    toolNames.add(tool.name);
    const inputProps = schemaCheck(tool, tp, add);
    const inputAllowed = (n: string) => inputProps.has(n) || tokenOnly(n);
    tool.strategies.forEach((s, si) => {
      const sp = `${tp}.strategies[${si}]`;
      checkStrategy(s, sp, inputAllowed, checkRequest, openOrigins, add);
      if (s.kind === "ui")
        for (const [i, step] of s.steps.entries()) languageCheck(step, `${sp}.steps[${i}]`, warn);
    });
    checkEvals(tool, tp, m.tools, add);
    if (tool.effect !== "read" && !tool.evalWrites) {
      const hasCleanup = tool.evals.some((e) => e.cleanup);
      if (!hasCleanup && !cleanupTargets.has(tool.name))
        add(
          `${tp}.evals`,
          "write-eval",
          "write tools need an eval with cleanup, must be used as another eval's cleanup, or set evalWrites.skip with a reason",
        );
    }
  });

  if (opts.knownSecrets?.length) {
    const secrets = opts.knownSecrets.filter((s) => s.length >= 8);
    walkStrings(m, "", (s, path) => {
      if (secrets.some((sec) => s.includes(sec)))
        add(
          path,
          "live-secret",
          "contains a value from the live browser session (cookie or token)",
        );
    });
  }

  return issues.length
    ? { ok: false, issues, warnings }
    : { ok: true, manifest: m, issues: [], warnings };
}

function schemaCheck(
  tool: ToolSpec,
  tp: string,
  add: (p: string, c: string, m: string) => void,
): Set<string> {
  for (const key of ["input", "output"] as const) {
    try {
      ajv.compile(tool[key]);
    } catch (e) {
      add(`${tp}.${key}`, "json-schema", (e as Error).message);
    }
  }
  if (tool.input.type !== "object")
    add(`${tp}.input.type`, "json-schema", 'input schema must have type "object"');
  if (tool.output.type !== "object")
    add(`${tp}.output.type`, "json-schema", 'output schema must have type "object"');
  const props = tool.input.properties;
  return new Set(props && typeof props === "object" ? Object.keys(props) : []);
}

function checkStrategy(
  s: Strategy,
  sp: string,
  allowed: (n: string) => boolean,
  checkRequest: (r: RequestSpec, p: string, a: (n: string) => boolean) => void,
  openOrigins: Set<string>,
  add: (p: string, c: string, m: string) => void,
) {
  if (s.kind === "request") {
    checkRequest(s.request, `${sp}.request`, allowed);
    selectCheck(s.select, `${sp}.select`, add);
    if (s.response.format === "html" && !s.extract)
      add(
        `${sp}.extract`,
        "extract",
        "an html response needs extract.js to turn the page into data",
      );
    if (s.extract) {
      if (s.response.format !== "html")
        add(
          `${sp}.extract`,
          "extract",
          'extract runs only on an html response (response.format "html")',
        );
      lintJs(s.extract.js, `${sp}.extract.js`, add);
    }
    return;
  }
  s.steps.forEach((step: UiStep, i) => {
    const p = `${sp}.steps[${i}]`;
    for (const n of collectPlaceholders(step))
      if (!allowed(n)) add(p, "placeholder", `unknown placeholder {{${n}}}`);
    if ("open" in step) {
      const o = originOf(step.open);
      if (!o) add(`${p}.open`, "url", "open needs an absolute http(s) URL with a literal origin");
      else if (!openOrigins.has(o)) add(`${p}.open`, "origin", `${o} is not in site.origins`);
    }
    if ("extract" in step && "js" in step.extract) lintJs(step.extract.js, `${p}.extract.js`, add);
  });
}

/** Text outside {{placeholders}} with a letter in it: words the site shows in its UI language. */
const hasWords = (s: string) => /\p{L}/u.test(s.replace(/\{\{[^}]*\}\}/g, ""));

/** Warn about each locator or wait/assert text in a UI step that depends on the page's language. */
function languageCheck(step: UiStep, p: string, warn: (p: string, c: string, m: string) => void) {
  const say = (path: string, text: string) =>
    warn(
      path,
      "language",
      `"${text}" is text in the page's language, so the step breaks for an account or region that sees the site in another language; use the css locator builder_act returned for this element, or a testid`,
    );
  const locator = (l: Locator | undefined, path: string) => {
    if (!l) return;
    const text =
      "role" in l
        ? l.name
        : "label" in l
          ? l.label
          : "placeholder" in l
            ? l.placeholder
            : "text" in l
              ? l.text
              : undefined;
    if (text && hasWords(text)) say(path, text);
  };
  const [kind, body] = Object.entries(step)[0] as [string, Record<string, unknown>];
  const at = `${p}.${kind}`;
  if ("click" in step) locator(step.click, at);
  else if ("fill" in step || "type" in step || "select" in step)
    locator(body.target as Locator, `${at}.target`);
  else if ("wait" in step || "assert" in step) {
    const w = "wait" in step ? step.wait : step.assert;
    locator(w.target, `${at}.target`);
    if (w.text && hasWords(w.text)) say(`${at}.text`, w.text);
  } else if ("extract" in step) {
    const e = step.extract;
    if ("text" in e) locator(e.text, `${at}.text`);
    if ("attr" in e) locator(e.attr.target, `${at}.attr.target`);
  }
}

function checkEvals(
  tool: ToolSpec,
  tp: string,
  tools: ToolSpec[],
  add: (p: string, c: string, m: string) => void,
) {
  const validate = (() => {
    try {
      return ajv.compile(tool.input);
    } catch {
      return undefined;
    }
  })();
  const evalScope = (n: string) => n === "run.id" || n.startsWith("account.");
  const followScope = (n: string) =>
    evalScope(n) || n.startsWith("result.") || n.startsWith("input.");
  tool.evals.forEach((e, ei) => {
    const ep = `${tp}.evals[${ei}]`;
    for (const n of collectPlaceholders(e.input))
      if (!evalScope(n)) add(`${ep}.input`, "placeholder", `unknown placeholder {{${n}}}`);
    if (validate && !validate(e.input))
      add(`${ep}.input`, "eval-input", ajv.errorsText(validate.errors, { dataVar: "input" }));
    for (const [k, a] of e.expect.entries()) {
      pathCheck(a.path, `${ep}.expect[${k}].path`, add);
      if (a.matches) regexCheck(a.matches, `${ep}.expect[${k}].matches`, add);
      for (const n of collectPlaceholders(a))
        if (!followScope(n))
          add(`${ep}.expect[${k}]`, "placeholder", `unknown placeholder {{${n}}}`);
    }
    for (const kind of ["verify", "cleanup"] as const) {
      const call = e[kind];
      if (!call) continue;
      if (!tools.some((t) => t.name === call.tool))
        add(`${ep}.${kind}.tool`, "unknown-tool", `no tool named "${call.tool}"`);
      for (const n of collectPlaceholders(call))
        if (!followScope(n)) add(`${ep}.${kind}`, "placeholder", `unknown placeholder {{${n}}}`);
    }
  });
}

function selectCheck(spec: unknown, path: string, add: (p: string, c: string, m: string) => void) {
  if (spec === undefined) return;
  if (typeof spec === "string") return pathCheck(spec, path, add);
  for (const [k, v] of Object.entries(spec as Record<string, unknown>)) {
    if (typeof v === "string") pathCheck(v, `${path}.${k}`, add);
    else {
      const rl = v as { from: string; fields: Record<string, string> };
      pathCheck(rl.from, `${path}.${k}.from`, add);
      for (const [f, fp] of Object.entries(rl.fields))
        pathCheck(fp, `${path}.${k}.fields.${f}`, add);
    }
  }
}

function pathCheck(p: string, path: string, add: (p: string, c: string, m: string) => void) {
  const err = checkPath(p);
  if (err) add(path, "select", err);
}

function regexCheck(pattern: string, path: string, add: (p: string, c: string, m: string) => void) {
  try {
    new RegExp(pattern);
  } catch (e) {
    add(path, "regex", (e as Error).message);
  }
}

function lintJs(js: string, path: string, add: (p: string, c: string, m: string) => void) {
  for (const [re, label] of FORBIDDEN_JS) {
    if (re.test(js)) add(path, "js-forbidden", `page scripts may not use ${label}`);
  }
}

/** Reject high-entropy literals in request parts: they are almost always tokens or signatures. */
function lintLiterals(
  r: RequestSpec,
  path: string,
  add: (p: string, c: string, m: string) => void,
) {
  walkStrings(r, path, (s, p, key) => {
    if (key && NOT_SECRET_KEY.test(key)) return;
    const literal = s.replace(/\{\{[^}]*\}\}/g, " ");
    for (const run of literal.match(SECRETISH_RUN) ?? []) {
      if (/^https?:/.test(run) || run.includes("/")) continue;
      if (looksSecret(run, 24)) {
        add(p, "secret", "high-entropy literal looks like a token or signature; use {{tokens.*}}");
        return;
      }
    }
  });
}

function walkStrings(
  value: unknown,
  path: string,
  fn: (s: string, path: string, key?: string) => void,
  key?: string,
) {
  if (typeof value === "string") fn(value, path, key);
  else if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) walkStrings(v, `${path}[${i}]`, fn, key);
  } else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) walkStrings(v, path ? `${path}.${k}` : k, fn, k);
}
