import { matchesAny } from "../auth/sessions.ts";
import { McpaError } from "../errors.ts";
import type { Locator, UiStep } from "../manifest/schema.ts";
import { renderInline, renderUrl } from "../manifest/template.ts";
import type { ExecContext } from "./context.ts";
import { checkSignals } from "./signals.ts";

type Ctx = Record<string, unknown>;

/** How to address a locator: a CSS selector, or the driver's `find` arguments. */
type Target = { css: string } | { find: string[]; flags: string[] };

function target(loc: Locator, ctx: Ctx): Target {
  const r = (s: string) => renderInline(s, ctx);
  if ("css" in loc) return { css: r(loc.css) };
  if ("role" in loc)
    return {
      find: ["role", loc.role],
      flags: [...(loc.name ? ["--name", r(loc.name)] : []), ...(loc.exact ? ["--exact"] : [])],
    };
  if ("label" in loc) return { find: ["label", r(loc.label)], flags: [] };
  if ("placeholder" in loc) return { find: ["placeholder", r(loc.placeholder)], flags: [] };
  if ("testid" in loc) return { find: ["testid", loc.testid], flags: [] };
  return { find: ["text", r(loc.text)], flags: loc.exact ? ["--exact"] : [] };
}

function action(t: Target, verb: string, ...values: string[]): string[] {
  return "css" in t ? [verb, t.css, ...values] : ["find", ...t.find, verb, ...values, ...t.flags];
}

function pickValue(data: Record<string, unknown>): unknown {
  for (const k of ["text", "value", "result", "attr"]) if (k in data) return data[k];
  return undefined;
}

/** Drive the site's UI step by step. Steps marked `submits` divide "nothing sent" from "maybe sent". */
export async function runUiStrategy(x: ExecContext, steps: UiStep[], input: Ctx): Promise<unknown> {
  const b = x.browser;
  const s = x.session;
  const openOrigins = new Set(x.manifest.site.origins.map((o) => new URL(o).origin));
  if (x.manifest.auth) openOrigins.add(new URL(x.manifest.auth.loginUrl).origin);
  let out: Record<string, unknown> = {};
  let submitted = false;

  const waitFor = async (t: Target, timeoutMs: number) => {
    if ("css" in t) {
      await b.cmd(s, ["wait", t.css], { timeoutMs: timeoutMs + 5000 });
      return;
    }
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        await b.cmd(s, ["find", ...t.find, "text", ...t.flags]);
        return;
      } catch (e) {
        if (Date.now() > deadline) throw e;
        await Bun.sleep(250);
      }
    }
  };

  for (const [i, step] of steps.entries()) {
    const started = Date.now();
    try {
      if ("open" in step) {
        const url = renderUrl(step.open, input);
        if (!openOrigins.has(new URL(url).origin))
          throw new McpaError("STEP_FAILED", `refusing to open ${url}`);
        const data = await b
          .cmd<{ url?: string; title?: string }>(s, ["open", url])
          .catch((e: unknown) => {
            // Chrome reports an HTTP error that came with an empty page as a failed navigation;
            // sites answer that way when they throttle or block a session. Before a submit it is
            // safe to stop; after one, the generic failure keeps the outcome unknown.
            if (!submitted && /ERR_HTTP_RESPONSE_CODE_FAILURE/.test(String(e)))
              throw new McpaError(
                "RATE_LIMITED",
                `${x.manifest.site.name} refused ${url} with an HTTP error and an empty page, as sites do when they rate limit or block a session; wait before calling it again`,
                { where: `steps[${i}].open`, preSend: true },
              );
            throw e;
          });
        await checkSignals(x.manifest, x.sessions, { url: data.url, text: data.title });
      } else if ("wait" in step) {
        const w = step.wait;
        const timeoutMs = w.timeoutMs ?? x.stepTimeoutMs;
        if (w.target) await waitFor(target(w.target, input), timeoutMs);
        if (w.text)
          await b.cmd(s, ["wait", "--text", renderInline(w.text, input)], {
            timeoutMs: timeoutMs + 5000,
          });
        if (w.url)
          await b.cmd(s, ["wait", "--url", renderInline(w.url, input)], {
            timeoutMs: timeoutMs + 5000,
          });
        if (w.load) await b.cmd(s, ["wait", "--load", w.load], { timeoutMs: timeoutMs + 5000 });
        if (w.ms) await b.cmd(s, ["wait", String(w.ms)]);
      } else if ("click" in step) {
        const t = target(step.click, input);
        // agent-browser (the probe) reports a CSS click on an element cut off by the viewport edge as done, yet
        // the click lands outside the page. Bring it into view first; `find` clicks already do.
        if ("css" in t) await b.cmd(s, ["scrollintoview", t.css]);
        await b.cmd(s, action(t, "click"));
        if (step.submits) submitted = true;
      } else if ("fill" in step) {
        await b.cmd(
          s,
          action(target(step.fill.target, input), "fill", renderInline(step.fill.value, input)),
        );
      } else if ("type" in step) {
        const t = target(step.type.target, input);
        const value = renderInline(step.type.value, input);
        // `find` has no type action: focus the element, then send real keystrokes.
        if ("css" in t) await b.cmd(s, ["type", t.css, value]);
        else {
          await b.cmd(s, action(t, "click"));
          await b.cmd(s, ["keyboard", "type", value]);
        }
      } else if ("select" in step) {
        await b.cmd(
          s,
          action(
            target(step.select.target, input),
            "select",
            renderInline(step.select.value, input),
          ),
        );
      } else if ("press" in step) {
        await b.cmd(s, ["press", step.press]);
        if (step.submits) submitted = true;
      } else if ("scroll" in step) {
        for (let n = 0; n < (step.scroll.times ?? 1); n++) {
          await b.cmd(s, ["scroll", step.scroll.direction, String(step.scroll.px ?? 600)]);
        }
      } else if ("extract" in step) {
        const e = step.extract;
        let value: unknown;
        if ("js" in e) {
          value = await b.evaluate(s, `(async (params) => { ${e.js} })(${JSON.stringify(input)})`);
        } else if ("text" in e) {
          const t = target(e.text, input);
          value = pickValue(
            await b.cmd(s, "css" in t ? ["get", "text", t.css] : action(t, "text")),
          );
        } else {
          const t = target(e.attr.target, input);
          if (!("css" in t))
            throw new McpaError("STEP_FAILED", "attr extraction needs a css target");
          value = pickValue(await b.cmd(s, ["get", "attr", t.css, e.attr.name]));
        }
        if (e.as) out[e.as] = value;
        else if (value && typeof value === "object" && !Array.isArray(value))
          out = { ...out, ...value };
        else out = { value };
      } else if ("assert" in step) {
        const a = step.assert;
        if (a.target) await waitFor(target(a.target, input), Math.min(5000, x.stepTimeoutMs));
        if (a.text) {
          const want = renderInline(a.text, input);
          const has = await b.evaluate<boolean>(
            s,
            `document.body.innerText.includes(${JSON.stringify(want)})`,
          );
          if (!has) throw new McpaError("STEP_FAILED", `page does not show "${want}"`);
        }
        if (a.url && !matchesAny(await b.url(s), [renderInline(a.url, input)]))
          throw new McpaError("STEP_FAILED", `page url does not match ${a.url}`);
      }
      if (("click" in step || "press" in step) && x.manifest.auth) {
        await checkSignals(x.manifest, x.sessions, { url: await b.url(s).catch(() => undefined) });
      }
      x.trace?.add("step", { i, kind: Object.keys(step)[0], ok: true, ms: Date.now() - started });
    } catch (e) {
      x.trace?.add("step", { i, kind: Object.keys(step)[0], ok: false, ms: Date.now() - started });
      if (
        e instanceof McpaError &&
        e.errorClass !== "BROWSER_ERROR" &&
        e.errorClass !== "STEP_FAILED"
      )
        throw e;
      const msg = e instanceof Error ? e.message : String(e);
      throw new McpaError("STEP_FAILED", `step ${i + 1} (${Object.keys(step)[0]}) failed: ${msg}`, {
        where: `steps[${i}].${Object.keys(step)[0]}`,
        preSend: !submitted,
      });
    }
  }
  return out;
}
