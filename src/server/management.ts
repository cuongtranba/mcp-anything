import { McpaError } from "../errors.ts";
import { runEvals } from "../evals/runner.ts";
import type { Runtime } from "../runtime.ts";
import { afterLoginLink, askToOpen } from "./login-wall.ts";
import { mcpToolName } from "./site-tools.ts";
import { fail, objectSchema, ok, requireString, type ToolDef } from "./tooldef.ts";

const siteArg = objectSchema(
  { site: { type: "string", description: "Site id, as listed by mcpa_sites" } },
  ["site"],
);

export const EVAL_INPUT = objectSchema(
  {
    site: { type: "string" },
    tools: {
      type: "array",
      items: { type: "string" },
      description: "Only these tools (manifest names)",
    },
    writes: {
      type: "boolean",
      description:
        "Also run write evals: they post for real on the user's own account and then delete what they posted",
    },
    drift: { type: "boolean", description: "Only re-run tools that are degraded or failing" },
  },
  ["site"],
);

export function evalTool(
  rt: Runtime,
  name: string,
  description: string,
  notify: () => Promise<void>,
): ToolDef {
  return {
    name,
    description,
    inputSchema: EVAL_INPUT,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async run(args) {
      try {
        const id = requireString(args, "site");
        const s = rt.store.get(id);
        if (!s) throw new McpaError("NOT_FOUND", `no site "${id}"`);
        if (!s.trusted)
          throw new McpaError(
            "UNTRUSTED_MANIFEST",
            `${id} is not trusted; run mcp-anything trust ${id}`,
          );
        const results = await runEvals(rt, s, {
          tools: args.tools as string[] | undefined,
          writes: args.writes === true,
          drift: args.drift === true,
        });
        await notify();
        return ok({ site: id, results });
      } catch (e) {
        return fail(e);
      }
    },
  };
}

export function managementTools(
  rt: Runtime,
  notify: () => Promise<void> = async () => {},
): ToolDef[] {
  const site = (args: Record<string, unknown>) => {
    const id = requireString(args, "site");
    const s = rt.store.get(id);
    if (!s)
      throw new McpaError(
        "NOT_FOUND",
        `no site "${id}"; call mcpa_sites to see the installed sites`,
      );
    return s;
  };
  return [
    evalTool(
      rt,
      "mcpa_eval",
      "Run a site's evals to prove its tools work (each strategy on its own) and update their status. Read evals only, unless writes is true.",
      notify,
    ),
    {
      name: "mcpa_sites",
      description:
        "List the websites mcp-anything can reach: login state, trust, and each tool's eval status (verified, degraded, unverified, failing).",
      inputSchema: objectSchema(),
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run() {
        const sites = [];
        for (const s of rt.store.sites) {
          const id = s.manifest.site.id;
          const records = await rt.status.read(id, s.hash);
          const profile = await rt.sessions.profile(id);
          const hasState = await rt.sessions.hasState(id);
          sites.push({
            id,
            name: s.manifest.site.name,
            version: s.manifest.site.version,
            source: s.source,
            trusted: s.trusted,
            login: hasState ? (profile.status ?? "active") : "none",
            account: profile.account ?? null,
            tools: s.manifest.tools.map((t) => ({
              name: mcpToolName(id, t.name),
              effect: t.effect,
              status: records[t.name]?.status ?? "unverified",
              lastEvalAt: records[t.name]?.lastEvalAt ?? null,
            })),
          });
        }
        return ok({
          sites,
          broken: rt.store.broken.map((b) => ({ path: b.path, issues: b.issues.slice(0, 10) })),
        });
      },
    },
    {
      name: "mcpa_login",
      description:
        "Log the user in to a site, or let them clear a security challenge. On their own computer a browser window opens at the site's login page and this waits (up to 10 minutes) until they have logged in. When the server runs elsewhere, it gives a login link instead: the user opens it, types the approval code the server printed, and logs in on the live login page. With importFrom, reuse the login of a browser the user is already signed in to instead. The saved session is encrypted.",
      inputSchema: objectSchema(
        {
          site: { type: "string", description: "Site id, as listed by mcpa_sites" },
          importFrom: {
            type: "string",
            description:
              'Use the site\'s cookies from a browser the user is already signed in to, instead of a login window: "dia", "chrome", a remote-debugging port or a ws:// DevTools URL. Only the site\'s own cookies are read, and they are saved only encrypted.',
          },
        },
        ["site"],
      ),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      async run(args, call) {
        try {
          const s = site(args);
          const m = s.manifest;
          // Served away from the user: a window here would not reach them, so give a login link.
          if (
            !(typeof args.importFrom === "string" && args.importFrom) &&
            rt.logins.view === "stream"
          ) {
            const resumed = await afterLoginLink(rt, m, "mcpa_login", call);
            if (resumed && resumed !== "resume") return resumed;
            if (resumed === "resume")
              return ok({
                site: m.site.id,
                status: "active",
                account: (await rt.sessions.profile(m.site.id)).account ?? null,
              });
            if (!m.auth)
              throw new McpaError(
                "NOT_FOUND",
                `${m.site.id} has no auth section; it needs no login`,
              );
            const link = await rt.logins.link(m);
            if (call?.canElicitUrl)
              return askToOpen(
                rt,
                m,
                "mcpa_login",
                call,
                link.url,
                link.run.id,
                `Log in to ${m.site.name}: open the link and type the approval code shown where mcp-anything runs.`,
              );
            return ok({
              site: m.site.id,
              status: "waiting",
              loginLink: link.url,
              next: "Ask the user to open loginLink (valid 10 minutes), type the approval code shown where mcp-anything runs, and log in there. Then call the site's tools again.",
            });
          }
          const profile =
            typeof args.importFrom === "string" && args.importFrom
              ? await rt.sessions.importLogin(s.manifest, args.importFrom)
              : await rt.sessions.login(s.manifest, { headed: true });
          rt.executor.resetSite(s.manifest.site.id);
          return ok({
            site: s.manifest.site.id,
            status: "active",
            account: profile.account ?? null,
          });
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      name: "mcpa_logout",
      description: "Delete the saved session for a site and close its browser.",
      inputSchema: siteArg,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      async run(args) {
        try {
          const s = site(args);
          await rt.sessions.logout(s.manifest.site.id);
          rt.executor.resetSite(s.manifest.site.id);
          return ok({ site: s.manifest.site.id, status: "logged out" });
        } catch (e) {
          return fail(e);
        }
      },
    },
  ];
}
