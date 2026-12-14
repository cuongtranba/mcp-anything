import { z } from "zod";

/** A string that may contain {{placeholder}} templates. */
const Tpl = z.string();

const HttpMethod = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/** A JSON value whose strings may contain templates. */
export type TemplateValue =
  string | number | boolean | null | TemplateValue[] | { [key: string]: TemplateValue };
const TemplateValue: z.ZodType<TemplateValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(TemplateValue),
    z.record(z.string(), TemplateValue),
  ]),
);

/** A form field is a template string, or {json: value} which is sent JSON-encoded. */
const FormValue = z.union([Tpl, z.strictObject({ json: TemplateValue })]);

export const RequestBody = z.union([
  z.strictObject({ json: TemplateValue }),
  z.strictObject({ form: z.record(z.string(), FormValue) }),
  z.strictObject({ text: Tpl, contentType: z.string().optional() }),
]);

export const RequestSpec = z.strictObject({
  method: HttpMethod.default("GET"),
  url: Tpl,
  query: z.record(z.string(), TemplateValue).optional(),
  headers: z.record(z.string(), Tpl).optional(),
  body: RequestBody.optional(),
});

export const ResponseSpec = z.strictObject({
  format: z.enum(["json", "json-xssi", "text"]).default("json"),
});

/** select: a path string, or an object of output keys to paths or record lists. */
export const RecordList = z.strictObject({
  from: z.string(),
  fields: z.record(z.string(), z.string()),
});
export const SelectSpec = z.union([
  z.string(),
  z.record(z.string(), z.union([z.string(), RecordList])),
]);

export const Locator = z.union([
  // name matches as a case-insensitive substring unless exact is set.
  z.strictObject({ role: z.string(), name: Tpl.optional(), exact: z.boolean().optional() }),
  z.strictObject({ label: Tpl }),
  z.strictObject({ placeholder: Tpl }),
  z.strictObject({ text: Tpl, exact: z.boolean().optional() }),
  z.strictObject({ testid: z.string() }),
  z.strictObject({ css: Tpl }),
]);

const submits = z.boolean().optional();
export const UiStep = z.union([
  z.strictObject({ open: Tpl }),
  z.strictObject({
    wait: z.strictObject({
      target: Locator.optional(),
      text: Tpl.optional(),
      url: Tpl.optional(),
      load: z.enum(["load", "domcontentloaded", "networkidle"]).optional(),
      ms: z.number().int().positive().optional(),
      timeoutMs: z.number().int().positive().optional(),
    }),
  }),
  z.strictObject({ click: Locator, submits }),
  z.strictObject({ fill: z.strictObject({ target: Locator, value: Tpl }) }),
  z.strictObject({ type: z.strictObject({ target: Locator, value: Tpl }) }),
  z.strictObject({ press: z.string(), submits }),
  z.strictObject({ select: z.strictObject({ target: Locator, value: Tpl }) }),
  z.strictObject({
    scroll: z.strictObject({
      direction: z.enum(["up", "down"]).default("down"),
      px: z.number().int().positive().optional(),
      times: z.number().int().positive().max(50).optional(),
    }),
  }),
  z.strictObject({
    extract: z.union([
      z.strictObject({ js: z.string(), as: z.string().optional() }),
      z.strictObject({ text: Locator, as: z.string() }),
      z.strictObject({
        attr: z.strictObject({ target: Locator, name: z.string() }),
        as: z.string(),
      }),
    ]),
  }),
  z.strictObject({
    assert: z.strictObject({
      target: Locator.optional(),
      text: Tpl.optional(),
      url: Tpl.optional(),
    }),
  }),
]);

/** A request strategy's response may also be html: a server-rendered page or fragment that extract reads. */
export const StrategyResponseSpec = z.strictObject({
  format: z.enum(["json", "json-xssi", "text", "html"]).default("json"),
});

export const RequestStrategy = z.strictObject({
  kind: z.literal("request"),
  request: RequestSpec,
  response: StrategyResponseSpec.default({ format: "json" }),
  /** For an html response: a page script given the parsed response as `doc` and the input as `params`. */
  extract: z.strictObject({ js: z.string() }).optional(),
  select: SelectSpec.optional(),
});
export const UiStrategy = z.strictObject({
  kind: z.literal("ui"),
  steps: z.array(UiStep).min(1),
});
export const Strategy = z.discriminatedUnion("kind", [RequestStrategy, UiStrategy]);

export const Token = z.union([
  z.strictObject({
    from: z.literal("cookie"),
    name: z.string(),
    ttlSeconds: z.number().optional(),
  }),
  z.strictObject({ from: z.literal("meta"), name: z.string(), ttlSeconds: z.number().optional() }),
  z.strictObject({ from: z.literal("eval"), js: z.string(), ttlSeconds: z.number().optional() }),
  z.strictObject({
    from: z.literal("regex"),
    pattern: z.string(),
    group: z.number().int().min(0).default(1),
    ttlSeconds: z.number().optional(),
  }),
  z.strictObject({
    from: z.literal("request"),
    request: RequestSpec,
    response: ResponseSpec.default({ format: "json" }),
    select: z.string(),
    ttlSeconds: z.number().optional(),
  }),
]);

export const Assertion = z.strictObject({
  path: z.string(),
  minItems: z.number().int().min(0).optional(),
  maxItems: z.number().int().min(0).optional(),
  nonEmpty: z.boolean().optional(),
  equals: TemplateValue.optional(),
  contains: Tpl.optional(),
  matches: z.string().optional(),
  type: z.enum(["string", "number", "boolean", "object", "array", "null"]).optional(),
});

const ToolCall = z.strictObject({
  tool: z.string(),
  input: z.record(z.string(), TemplateValue),
  expect: z.array(Assertion).default([]),
});

export const EvalCase = z.strictObject({
  name: z.string().min(1),
  input: z.record(z.string(), TemplateValue),
  expect: z.array(Assertion).default([]),
  verify: ToolCall.optional(),
  cleanup: ToolCall.omit({ expect: true }).optional(),
});

/** A JSON Schema object; compiled and checked separately with ajv. */
const JsonSchema = z.record(z.string(), z.unknown());

export const ToolSpec = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/, "tool names are snake_case"),
  description: z.string().min(1),
  effect: z.enum(["read", "write", "destructive"]),
  idempotent: z.boolean().default(false),
  input: JsonSchema,
  output: JsonSchema,
  strategies: z.array(Strategy).min(1),
  evals: z.array(EvalCase).default([]),
  evalWrites: z.strictObject({ skip: z.literal(true), reason: z.string().min(1) }).optional(),
});

export const AuthCheck = z.union([
  z.strictObject({
    request: RequestSpec,
    response: ResponseSpec.default({ format: "json" }),
    select: z.string(),
    account: z.record(z.string(), z.string()).optional(),
  }),
  z.strictObject({ js: z.string(), url: z.string().optional() }),
]);

export const Auth = z.strictObject({
  required: z.boolean().default(false),
  loginUrl: z.string().url(),
  check: AuthCheck,
  expired: z
    .strictObject({
      statuses: z.array(z.number().int()).default([401]),
      urlPatterns: z.array(z.string()).default([]),
    })
    .default({ statuses: [401], urlPatterns: [] }),
  challenge: z
    .strictObject({
      urlPatterns: z.array(z.string()).default([]),
      textPatterns: z.array(z.string()).default([]),
    })
    .default({ urlPatterns: [], textPatterns: [] }),
});

export const Limits = z.strictObject({
  minIntervalMs: z.number().int().min(0).default(2500),
  jitterMs: z.number().int().min(0).default(1500),
  maxPerHour: z.number().int().positive().default(200),
  maxWritesPerHour: z.number().int().positive().default(10),
});

export const Manifest = z.strictObject({
  $schema: z.string().optional(),
  manifestVersion: z.literal(1),
  site: z.strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "site ids are lowercase with dashes"),
    name: z.string().min(1),
    version: z.string().regex(/^\d+\.\d+\.\d+/, "site.version is semver"),
    origins: z.array(z.string().url()).min(1),
    startUrl: z.string().url(),
  }),
  auth: Auth.optional(),
  limits: Limits.default({
    minIntervalMs: 2500,
    jitterMs: 1500,
    maxPerHour: 200,
    maxWritesPerHour: 10,
  }),
  tokens: z.record(z.string().regex(/^[a-zA-Z_]\w*$/), Token).default({}),
  tools: z.array(ToolSpec).min(1),
});

export type Manifest = z.output<typeof Manifest>;
export type ManifestInput = z.input<typeof Manifest>;
export type ToolSpec = z.output<typeof ToolSpec>;
export type Strategy = z.output<typeof Strategy>;
export type RequestSpec = z.output<typeof RequestSpec>;
export type ResponseSpec = z.output<typeof ResponseSpec>;
export type SelectSpec = z.output<typeof SelectSpec>;
export type UiStep = z.output<typeof UiStep>;
export type Locator = z.output<typeof Locator>;
export type Token = z.output<typeof Token>;
export type EvalCase = z.output<typeof EvalCase>;
export type Assertion = z.output<typeof Assertion>;
export type Auth = z.output<typeof Auth>;
