import type { Sessions } from "../auth/sessions.ts";
import type { BrowserDriver } from "../browser/driver.ts";
import type { CallTrace } from "../debug/trace.ts";
import type { Manifest, ToolSpec } from "../manifest/schema.ts";
import type { TokenCache } from "./tokens.ts";

export interface ExecContext {
  browser: BrowserDriver;
  sessions: Sessions;
  manifest: Manifest;
  tool: ToolSpec;
  session: string;
  tokens: TokenCache;
  requestTimeoutMs: number;
  stepTimeoutMs: number;
  trace?: CallTrace;
}
