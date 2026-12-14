import type {
  CallToolResult,
  InputRequiredResult,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import type { ClientInfo } from "../debug/assemble.ts";
import { McpaError, toMcpaError } from "../errors.ts";

/** What a tool call knows about its caller, whichever protocol revision it speaks. */
export interface CallContext {
  client?: ClientInfo;
  /** The client can ask its user a question (MCP elicitation). */
  canElicit: boolean;
  /** The client can open a URL for its user (MCP URL-mode elicitation). */
  canElicitUrl?: boolean;
  /** Answers to questions this tool asked in an earlier round (2026-07-28 input_required). */
  inputResponses?: Record<string, unknown>;
  /** The state this tool returned with its last input_required round, echoed back (untrusted). */
  requestState?: string;
  /** The OAuth client calling over HTTP. */
  clientId?: string;
}

export interface ToolDef {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
  run(
    args: Record<string, unknown>,
    call?: CallContext,
  ): Promise<CallToolResult | InputRequiredResult>;
}

export function ok(structured: Record<string, unknown>, text?: string): CallToolResult {
  return {
    content: [{ type: "text", text: text ?? JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
  };
}

export function fail(e: unknown, extra?: string): CallToolResult {
  const err = toMcpaError(e);
  const lines = [`${err.errorClass}: ${err.message}`];
  for (const f of err.failures)
    lines.push(`- tried ${f.kind} (strategy ${f.strategyIndex}): ${f.errorClass} ${f.message}`);
  if (extra) lines.push(extra);
  return { isError: true, content: [{ type: "text", text: lines.join("\n") }] };
}

export function requireString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || !v) throw new McpaError("INPUT_INVALID", `"${key}" is required`);
  return v;
}

export const objectSchema = (
  properties: Record<string, unknown> = {},
  required: string[] = [],
): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
