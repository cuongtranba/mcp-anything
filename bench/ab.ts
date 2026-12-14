/**
 * The timing gate: runs bench/run.ts for HEAD and for a base commit, alternating on the same
 * machine, and fails when a scenario's median got slower than the base by more than both
 * thresholds. It also fails when HEAD's command counts differ from bench/baseline.json.
 *
 *   bun bench/ab.ts <base-ref> [--rounds 3] [--iterations 15]
 *
 * The base runs this checkout's harness and fixture against the base commit's engine (`--src`),
 * so both sides run the same scenarios (ADR 0027).
 */
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compareCounts, median, type RunResult, readBaseline, type ScenarioResult } from "./run.ts";

/** Slower than the base by more than this factor… */
export const MAX_RATIO = 1.25;
/** …and by more than this many milliseconds, so a few ms of noise on a fast call never fails. */
export const MIN_DELTA_MS = 5;

const REPO = new URL("..", import.meta.url).pathname;
const RUN = new URL("./run.ts", import.meta.url).pathname;

function sh(cmd: string[], cwd = REPO): string {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0)
    throw new Error(
      `${cmd.join(" ")} failed: ${r.stderr.toString().trim() || r.stdout.toString()}`,
    );
  return r.stdout.toString().trim();
}

async function runOnce(src: string, iterations: number, out: string): Promise<RunResult> {
  const proc = Bun.spawn(
    ["bun", RUN, "--src", src, "--out", out, "--no-check", "--iterations", String(iterations)],
    { cwd: REPO, stdout: "inherit", stderr: "inherit" },
  );
  if ((await proc.exited) !== 0) throw new Error(`bench run for ${src} failed`);
  return (await Bun.file(out).json()) as RunResult;
}

function merge(into: Record<string, ScenarioResult>, run: RunResult): void {
  for (const [name, r] of Object.entries(run.scenarios)) {
    const had = into[name];
    into[name] = had ? { commands: r.commands, ms: [...had.ms, ...r.ms] } : { ...r, ms: [...r.ms] };
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      rounds: { type: "string", default: "3" },
      iterations: { type: "string", default: "15" },
    },
  });
  const ref = positionals[0];
  if (!ref) {
    console.error("usage: bun bench/ab.ts <base-ref> [--rounds 3] [--iterations 15]");
    return 2;
  }
  const head = sh(["git", "rev-parse", "HEAD"]);
  // A push that creates a branch has no "before" commit (all zeros): compare with the parent.
  const base = sh(["git", "rev-parse", /^0+$/.test(ref) ? "HEAD~1" : `${ref}^{commit}`]);
  const rounds = Number(values.rounds);
  const iterations = Number(values.iterations);

  const tmp = await mkdtemp(join(tmpdir(), "mcpa-bench-ab-"));
  const baseDir = join(tmp, "base");
  const lines: string[] = [];
  let failed = false;
  try {
    sh(["git", "worktree", "add", "--detach", baseDir, base]);
    sh(["bun", "install", "--frozen-lockfile"], baseDir);

    const sides = {
      head: {} as Record<string, ScenarioResult>,
      base: {} as Record<string, ScenarioResult>,
    };
    let baseError: string | undefined;
    for (let r = 0; r < rounds; r++) {
      // Alternate the order, so warming and drift on the machine fall on both sides alike.
      const order = r % 2 ? (["head", "base"] as const) : (["base", "head"] as const);
      for (const side of order) {
        if (side === "base" && baseError) continue;
        console.log(`\n== round ${r + 1}/${rounds}: ${side} ==`);
        const out = join(tmp, `${side}-${r}.json`);
        try {
          merge(sides[side], await runOnce(side === "head" ? REPO : baseDir, iterations, out));
        } catch (e) {
          if (side === "head") throw e;
          baseError = (e as Error).message;
        }
      }
    }

    lines.push(`### Performance: ${head.slice(0, 7)} against ${base.slice(0, 7)}`, "");
    const headRun: RunResult = { src: REPO, scenarios: sides.head };
    const countDiffs = compareCounts(headRun, await readBaseline());
    if (countDiffs.length) {
      failed = true;
      lines.push("**Command counts differ from bench/baseline.json:**", "");
      for (const d of countDiffs) lines.push(`- ${d}`);
      lines.push("", "If intended, run `bun run bench:update` and commit the baseline.", "");
    }

    if (baseError) {
      // The base engine cannot run this harness (its public API differs): only counts are gated.
      lines.push(
        `**Timing not compared:** the base commit could not run the bench (${baseError}).`,
      );
      console.log("::warning::Timing not compared: the base commit could not run the bench");
    } else {
      lines.push(
        "| scenario | commands (base → head) | base median ms | head median ms | change | |",
        "| --- | --- | ---: | ---: | ---: | --- |",
      );
      for (const [name, h] of Object.entries(sides.head)) {
        const b = sides.base[name];
        if (!b) {
          lines.push(`| ${name} | ${h.commands ?? "-"} | – | ${median(h.ms).toFixed(1)} | new | |`);
          continue;
        }
        const bm = median(b.ms);
        const hm = median(h.ms);
        const slow = hm > bm * MAX_RATIO && hm - bm > MIN_DELTA_MS;
        if (slow) failed = true;
        lines.push(
          `| ${name} | ${b.commands ?? "-"} → ${h.commands ?? "-"} | ${bm.toFixed(1)} | ${hm.toFixed(1)} | ${(((hm - bm) / bm) * 100).toFixed(0)}% | ${slow ? "**slower**" : "ok"} |`,
        );
      }
      lines.push(
        "",
        `A scenario fails when its median is over ${MAX_RATIO}× the base and more than ${MIN_DELTA_MS} ms slower (${rounds} alternating rounds, ${iterations} calls each).`,
      );
    }
  } finally {
    Bun.spawnSync(["git", "worktree", "remove", "--force", baseDir], { cwd: REPO });
    await rm(tmp, { recursive: true, force: true });
  }

  const report = lines.join("\n");
  console.log(`\n${report}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  console.log(failed ? "Performance gate: FAILED" : "Performance gate: passed");
  return failed ? 1 : 0;
}

if (import.meta.main) process.exit(await main());
