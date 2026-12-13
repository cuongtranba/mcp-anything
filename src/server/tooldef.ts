import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { McpaError, toMcpaError } from "../errors.ts";

export interface ToolDef {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
  run(args: Record<string, unknown>): Promise<CallToolResult>;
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
