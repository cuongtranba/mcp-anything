export type ErrorClass =
  | "LOGIN_REQUIRED"
  | "LOGIN_TIMEOUT"
  | "SESSION_EXPIRED"
  | "CHALLENGE_REQUIRED"
  | "OUTCOME_UNKNOWN"
  | "RATE_LIMITED"
  | "BROWSER_ERROR"
  | "REQUEST_FAILED"
  | "SELECT_MISMATCH"
  | "OUTPUT_INVALID"
  | "STEP_FAILED"
  | "TOKEN_FAILED"
  | "INPUT_INVALID"
  | "NOT_FOUND"
  | "UNTRUSTED_MANIFEST"
  | "STATE_NOT_ENCRYPTED"
  | "KEY_UNAVAILABLE"
  | "REPORT_BLOCKED"
  | "REPORT_UNCONFIRMED";

export interface ErrorDetail {
  /** The failure happened before anything was sent to the site, so a retry cannot duplicate a write. */
  preSend?: boolean;
  status?: number;
  /** Failing UI step index or endpoint template. */
  where?: string;
  strategy?: string;
}

export interface StrategyFailure {
  strategyIndex: number;
  kind: string;
  errorClass: ErrorClass;
  message: string;
  where?: string;
  status?: number;
}

export class McpaError extends Error {
  /** Strategies that were tried and failed before this error, in order. */
  failures: StrategyFailure[] = [];

  constructor(
    readonly errorClass: ErrorClass,
    message: string,
    readonly detail: ErrorDetail = {},
  ) {
    super(message);
    this.name = "McpaError";
  }
}

/** Errors that stop a call outright and must never trigger a strategy fallback. */
export const STOPPING: ReadonlySet<ErrorClass> = new Set([
  "LOGIN_REQUIRED",
  "SESSION_EXPIRED",
  "CHALLENGE_REQUIRED",
  "OUTCOME_UNKNOWN",
  "RATE_LIMITED",
  "INPUT_INVALID",
  "UNTRUSTED_MANIFEST",
  "STATE_NOT_ENCRYPTED",
  "KEY_UNAVAILABLE",
]);

/** Failures that point at a broken manifest or runtime, so a bug report can help. */
export const REPORTABLE: ReadonlySet<ErrorClass> = new Set([
  "OUTCOME_UNKNOWN",
  "BROWSER_ERROR",
  "REQUEST_FAILED",
  "SELECT_MISMATCH",
  "OUTPUT_INVALID",
  "STEP_FAILED",
  "TOKEN_FAILED",
]);

export function toMcpaError(e: unknown): McpaError {
  if (e instanceof McpaError) return e;
  return new McpaError("BROWSER_ERROR", e instanceof Error ? e.message : String(e));
}
