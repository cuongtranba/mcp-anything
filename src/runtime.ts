import { getStateKey, type KeySource } from "./auth/keys.ts";
import { Sessions } from "./auth/sessions.ts";
import { AgentBrowser } from "./browser/driver.ts";
import { StatusStore } from "./evals/status.ts";
import { Executor, type ExecutorOptions } from "./exec/executor.ts";
import { ManifestStore } from "./manifest/store.ts";
import { defaultHome, ensureHome, namespaceFor, type Paths, pathsFor } from "./paths.ts";

export interface Runtime {
  paths: Paths;
  browser: AgentBrowser;
  sessions: Sessions;
  executor: Executor;
  store: ManifestStore;
  status: StatusStore;
  keySource: KeySource;
}

export interface RuntimeOptions {
  home?: string;
  bundledDir?: string;
  executor?: ExecutorOptions;
  /** Browser session-name prefix (default "mcpa"). */
  sessionPrefix?: string;
}

export async function createRuntime(o: RuntimeOptions = {}): Promise<Runtime> {
  const home = o.home ?? defaultHome();
  const paths = pathsFor(home);
  await ensureHome(paths);
  const { key, source } = await getStateKey();
  const browser = new AgentBrowser({
    configPath: paths.agentBrowserConfig,
    key,
    namespace: namespaceFor(home),
    cwd: home,
  });
  const sessions = new Sessions(browser, paths, o.sessionPrefix);
  const store = await new ManifestStore(paths, o.bundledDir).load();
  return {
    paths,
    browser,
    sessions,
    executor: new Executor(sessions, o.executor),
    store,
    status: new StatusStore(paths),
    keySource: source,
  };
}
