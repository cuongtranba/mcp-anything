import { McpaError } from "../errors.ts";
import { runEvals } from "../evals/runner.ts";
import type { Runtime } from "../runtime.ts";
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
        "Open a visible browser window on the user's screen at the site's login page and wait (up to 10 minutes) until they have logged in. Also use it to clear a security challenge. With importFrom, reuse the login of a browser the user is already signed in to instead. The saved session is encrypted.",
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
      async run(args) {
        try {
          const s = site(args);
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
