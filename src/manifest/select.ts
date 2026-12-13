import { McpaError } from "../errors.ts";
import type { SelectSpec } from "./schema.ts";

type Op = { key: string } | { index: number } | { map: true };

function parsePath(path: string): Op[] {
  const ops: Op[] = [];
  for (const raw of path.split(".")) {
    if (raw === "") continue;
    const m = /^([^[\]]*)((?:\[\d*\])*)$/.exec(raw);
    if (!m) throw new Error(`bad path segment "${raw}" in "${path}"`);
    if (m[1]) ops.push({ key: m[1] });
    for (const b of (m[2] as string).match(/\[\d*\]/g) ?? []) {
      ops.push(b === "[]" ? { map: true } : { index: Number(b.slice(1, -1)) });
    }
  }
  return ops;
}

function walk(value: unknown, ops: Op[]): unknown {
  let cur = value;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i] as Op;
    if (cur === undefined || cur === null) return undefined;
    if ("map" in op) {
      if (!Array.isArray(cur)) return undefined;
      const rest = ops.slice(i + 1);
      return cur.map((item) => walk(item, rest));
    }
    if ("index" in op) {
      cur = Array.isArray(cur) ? cur[op.index] : undefined;
    } else {
      cur = typeof cur === "object" ? (cur as Record<string, unknown>)[op.key] : undefined;
    }
  }
  return cur;
}

/** Read a value with the select path language: `a.b[0].c` reads, `a.b[].c` maps over an array. */
export function getPath(value: unknown, path: string): unknown {
  return walk(value, parsePath(path));
}

/** Check a path is well-formed without evaluating it. */
export function checkPath(path: string): string | undefined {
  try {
    parsePath(path);
    return undefined;
  } catch (e) {
    return (e as Error).message;
  }
}

function mismatch(path: string): McpaError {
  return new McpaError("SELECT_MISMATCH", `response has nothing at "${path}"`, { where: path });
}

/**
 * Shape raw data into tool output with a select spec. A path that resolves to nothing, or a
 * record list whose source is not an array, means the response changed shape: it throws
 * SELECT_MISMATCH so the caller can fall back. Missing fields inside records are allowed.
 */
export function select(data: unknown, spec: SelectSpec | undefined): unknown {
  if (spec === undefined) return data;
  if (typeof spec === "string") {
    const v = getPath(data, spec);
    if (v === undefined) throw mismatch(spec);
    return v;
  }
  const out: Record<string, unknown> = {};
  for (const [key, s] of Object.entries(spec)) {
    if (typeof s === "string") {
      const v = getPath(data, s);
      if (v === undefined) throw mismatch(s);
      out[key] = v;
      continue;
    }
    const list = getPath(data, s.from);
    if (!Array.isArray(list)) throw mismatch(s.from);
    out[key] = list.map((item) => {
      const rec: Record<string, unknown> = {};
      for (const [f, p] of Object.entries(s.fields)) rec[f] = getPath(item, p);
      return rec;
    });
  }
  return out;
}
