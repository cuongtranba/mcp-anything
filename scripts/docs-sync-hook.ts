// Claude Code Stop hook: before the agent ends its turn, check that the docs
// moved with the code, as docs/contributing.md "Update docs with the change"
// asks. It cannot tell a refactor from a behaviour change, so it asks once per
// set of gaps and lets the agent answer "no reader can see this".
// Wired in .claude/settings.json; keep RULES in step with that table.

export {}; // a module, for top-level await

type Status = "A" | "M" | "D";
type Changes = Map<string, Status>;

interface Rule {
  /** The changed files that make this rule apply. */
  triggers(c: Changes): string[];
  /** True when the docs this rule wants already changed. */
  satisfied(c: Changes): boolean;
  ask: string;
}

const isCode = (p: string) => p.startsWith("src/") && p.endsWith(".ts");
const added = (c: Changes, test: (p: string) => boolean) =>
  [...c].filter(([p, s]) => s === "A" && test(p)).map(([p]) => p);
const touched = (c: Changes, test: (p: string) => boolean) => [...c.keys()].filter((p) => test(p));
const anyChanged = (c: Changes, ...paths: string[]) => paths.some((p) => c.has(p));
const isAdr = (p: string) => /^docs\/decisions\/\d{4}-.+\.md$/.test(p);
const newAdr = (c: Changes) => added(c, isAdr).length > 0;

// Files behind the invariants in AGENTS.md (ADRs 0005, 0010, 0011, 0013, 0017, 0024).
const invariantArea = [
  "src/redact.ts",
  "src/debug/",
  "src/auth/",
  "src/browser/",
  "src/exec/",
  "src/server/http.ts",
  "src/server/oauth.ts",
];

const RULES: Rule[] = [
  {
    triggers: (c) => touched(c, (p) => p === "src/manifest/schema.ts"),
    satisfied: (c) => c.has("schema/manifest.schema.json"),
    ask: "Manifest schema changed: run `bun run schema` and commit schema/manifest.schema.json.",
  },
  {
    triggers: (c) => touched(c, (p) => p === "src/manifest/schema.ts"),
    satisfied: (c) => anyChanged(c, "docs/SPEC.md") && anyChanged(c, "skill/SKILL.md"),
    ask: 'Manifest schema changed: update SPEC §4 and the "Manifest shape" section of skill/SKILL.md.',
  },
  {
    triggers: () => (depsChanged ? ["package.json"] : []),
    satisfied: newAdr,
    ask: "A dependency was added or removed: that is a decision, so add an ADR in docs/decisions/ (and its index), or amend the ADR that chose the old one.",
  },
  {
    triggers: (c) => touched(c, (p) => invariantArea.some((a) => p.startsWith(a))),
    satisfied: (c) => newAdr(c) || anyChanged(c, "docs/SPEC.md"),
    ask: "Security or write-safety code changed (AGENTS.md invariants): if a rule changed, add an ADR that amends the old one; if behaviour changed, update docs/SPEC.md.",
  },
  {
    triggers: (c) => added(c, isCode),
    satisfied: (c) => anyChanged(c, "docs/SPEC.md", "docs/flows.md", "AGENTS.md"),
    ask: "New module under src/: add it to the AGENTS.md Map if it owns a new area, docs/SPEC.md for its design, docs/flows.md if it joins a flow.",
  },
  {
    triggers: (c) =>
      touched(c, (p) => ["src/cli.ts", "src/scaffold.ts", "src/site-package.ts"].includes(p)),
    satisfied: (c) => anyChanged(c, "README.md", "docs/GETTING-STARTED.md", "CHANGELOG.md"),
    ask: "Commands or the site-package flow changed: update README.md / docs/GETTING-STARTED.md and CHANGELOG.md.",
  },
  {
    triggers: (c) => touched(c, (p) => p === "src/index.ts"),
    satisfied: (c) => c.has("CHANGELOG.md"),
    ask: "The public API (src/index.ts) changed: site packages import it, so add a CHANGELOG.md entry.",
  },
  {
    triggers: (c) => touched(c, (p) => p === "src/server/builder.ts" || p.startsWith("src/probe/")),
    satisfied: (c) => anyChanged(c, "skill/SKILL.md", "template/AGENTS.md"),
    ask: "Builder tools changed: update skill/SKILL.md and template/AGENTS.md, which tell agents how to build sites.",
  },
  {
    triggers: (c) => touched(c, isCode),
    satisfied: (c) =>
      newAdr(c) ||
      anyChanged(c, "docs/SPEC.md", "docs/flows.md", "CHANGELOG.md", "docs/glossary.md"),
    ask: "Code under src/ changed: behaviour or design → docs/SPEC.md, a moved flow → docs/flows.md, user-visible → CHANGELOG.md, a new term → docs/glossary.md, a decision → a new ADR.",
  },
  {
    triggers: (c) => added(c, (p) => p.startsWith("template/")),
    satisfied: (c) => c.has("scripts/smoke-pack.ts"),
    ask: "New template file: add it to the file list in scripts/smoke-pack.ts (and package.json files for a new top-level dir).",
  },
  {
    triggers: (c) => added(c, isAdr),
    satisfied: (c) => c.has("docs/decisions/README.md"),
    ask: "New ADR: add it to the index in docs/decisions/README.md.",
  },
  {
    triggers: (c) => added(c, (p) => /^docs\/[^/]+\.md$/.test(p)),
    satisfied: (c) => anyChanged(c, "docs/README.md") && anyChanged(c, "llms.txt"),
    ask: "New doc: list it in docs/README.md and llms.txt.",
  },
];

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

function git(...args: string[]): string | undefined {
  const r = Bun.spawnSync(["git", ...args], { cwd: root, stderr: "ignore" });
  return r.exitCode === 0 ? r.stdout.toString() : undefined;
}

// Commits not pushed yet plus the working tree: commits go straight to main
// (ADR 0020), so a finished change is often already committed.
const upstream = git("rev-parse", "--verify", "-q", "@{upstream}")?.trim();
const base = (upstream && git("merge-base", "HEAD", upstream)?.trim()) || "HEAD";

async function dependencyChange(): Promise<boolean> {
  const deps = (text: string | undefined) => {
    const pkg = JSON.parse(text ?? "{}") as Record<string, Record<string, string> | undefined>;
    return new Set(
      ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((k) =>
        Object.keys(pkg[k] ?? {}),
      ),
    );
  };
  try {
    const before = deps(git("show", `${base}:package.json`));
    const after = deps(await Bun.file(`${root}/package.json`).text());
    return before.size !== after.size || [...before].some((d) => !after.has(d));
  } catch {
    return false; // a half-edited package.json: leave it to the gate
  }
}

function changes(): Changes | undefined {
  const diff = git("diff", "--name-status", "--no-renames", base);
  const untracked = git("ls-files", "--others", "--exclude-standard");
  if (diff === undefined || untracked === undefined) return undefined;
  const c: Changes = new Map();
  for (const line of diff.split("\n")) {
    const [status, path] = line.split("\t");
    if (path && (status === "A" || status === "M" || status === "D")) c.set(path, status);
  }
  for (const path of untracked.split("\n")) if (path) c.set(path, "A");
  return c;
}

const input = JSON.parse((await Bun.stdin.text()) || "{}") as { stop_hook_active?: boolean };
// Already continuing because of this hook: let the agent stop.
if (input.stop_hook_active) process.exit(0);

const c = changes();
if (!c || c.size === 0) process.exit(0);
const depsChanged = c.has("package.json") && (await dependencyChange());

const gaps = RULES.flatMap((rule) => {
  const files = rule.triggers(c);
  return files.length > 0 && !rule.satisfied(c)
    ? [`- ${rule.ask}\n  (${files.slice(0, 5).join(", ")}${files.length > 5 ? ", …" : ""})`]
    : [];
});
if (gaps.length === 0) process.exit(0);

// Ask once per set of gaps, so a refactor the agent has judged invisible to
// readers is not nagged about every turn.
const reason = [
  'Docs sync (docs/contributing.md "Update docs with the change"): code changed but these docs did not move with it:',
  ...gaps,
  "",
  'Update them in the same commit as the code (ADRs are append-only: amend with a new one, per docs/decisions/README.md), then check links, anchors and Mermaid as in docs/contributing.md "Check docs".',
  "If no reader can see the change (a refactor, a test-only or internal fix), say that in one line and stop. This check will not repeat for the same gaps.",
].join("\n");
const seenPath = git("rev-parse", "--git-path", "mcpa-docs-sync-seen")?.trim();
const seenFile = seenPath && Bun.file(seenPath.startsWith("/") ? seenPath : `${root}/${seenPath}`);
const fingerprint = Bun.hash(reason).toString();
if (seenFile && (await seenFile.exists()) && (await seenFile.text()) === fingerprint)
  process.exit(0);
if (seenFile) await Bun.write(seenFile, fingerprint);

console.log(JSON.stringify({ decision: "block", reason }));
