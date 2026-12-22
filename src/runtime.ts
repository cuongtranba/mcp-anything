import { getStateKey, type KeySource } from "./auth/keys.ts";
import { LoginRuns } from "./auth/login-runs.ts";
import { Sessions } from "./auth/sessions.ts";
import { ChromeBrowser } from "./browser/chrome-driver.ts";
import { AgentBrowser } from "./browser/driver.ts";
import { ReportStore } from "./debug/reports.ts";
import { StatusStore } from "./evals/status.ts";
import { Executor, type ExecutorOptions } from "./exec/executor.ts";
import { ManifestStore } from "./manifest/store.ts";
import { defaultHome, ensureHome, namespaceFor, type Paths, pathsFor } from "./paths.ts";

export interface Runtime {
  paths: Paths;
  /** Runs the tools and logins. */
  browser: ChromeBrowser;
  /** Runs the builder's probe, and nothing else: only building a site needs agent-browser. */
  probeBrowser: AgentBrowser;
  sessions: Sessions;
  /** Login links and the login runs behind them. */
  logins: LoginRuns;
  executor: Executor;
  store: ManifestStore;
  status: StatusStore;
  reports: ReportStore;
  keySource: KeySource;
  /** Kept in memory only, for the secret scan before a report leaves the machine. */
  stateKey: string;
  /** Write a redacted trace of every call (serve --debug or MCPA_DEBUG=1). */
  debug: boolean;
}

export interface RuntimeOptions {
  home?: string;
  /** Serve the manifest.json of this site package instead of ~/.mcp-anything/sites. */
  siteDir?: string;
  executor?: ExecutorOptions;
  /** Browser session-name prefix (default "mcpa"). */
  sessionPrefix?: string;
  debug?: boolean;
}

export async function createRuntime(o: RuntimeOptions = {}): Promise<Runtime> {
  const home = o.home ?? defaultHome();
  const paths = pathsFor(home);
  await ensureHome(paths);
  const { key, source } = await getStateKey();
  const browser = new ChromeBrowser({ key });
  const probeBrowser = new AgentBrowser({
    configPath: paths.agentBrowserConfig,
    key,
    namespace: namespaceFor(home),
    cwd: home,
    ...(process.env.MCPA_AGENT_BROWSER_BIN ? { bin: process.env.MCPA_AGENT_BROWSER_BIN } : {}),
  });
  const sessions = new Sessions(browser, paths, o.sessionPrefix);
  const store = await new ManifestStore(paths, o.siteDir).load();
  const executor = new Executor(sessions, o.executor);
  const logins = new LoginRuns(sessions);
  logins.onLoggedIn = (id) => executor.resetSite(id);
  return {
    paths,
    browser,
    probeBrowser,
    sessions,
    logins,
    executor,
    store,
    status: new StatusStore(paths),
    reports: new ReportStore(paths.reports, paths.traces),
    keySource: source,
    stateKey: key,
    debug: o.debug === true || process.env.MCPA_DEBUG === "1",
  };
}
