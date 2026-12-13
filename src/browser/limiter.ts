import { McpaError } from "../errors.ts";
import type { Manifest } from "../manifest/schema.ts";

const HOUR = 3_600_000;

/** Serializes calls to one site and keeps them human-paced: min interval + jitter + hourly caps. */
export class SiteLimiter {
  private chain: Promise<unknown> = Promise.resolve();
  private last = 0;
  private readonly calls: number[] = [];
  private readonly writes: number[] = [];

  constructor(private readonly limits: Manifest["limits"]) {}

  run<T>(isWrite: boolean, fn: () => Promise<T>): Promise<T> {
    const task = async () => {
      const now = Date.now();
      prune(this.calls, now);
      prune(this.writes, now);
      if (this.calls.length >= this.limits.maxPerHour)
        throw new McpaError(
          "RATE_LIMITED",
          `hourly limit of ${this.limits.maxPerHour} calls reached`,
          { preSend: true },
        );
      if (isWrite && this.writes.length >= this.limits.maxWritesPerHour)
        throw new McpaError(
          "RATE_LIMITED",
          `hourly limit of ${this.limits.maxWritesPerHour} writes reached`,
          {
            preSend: true,
          },
        );
      const gap = this.limits.minIntervalMs + Math.random() * this.limits.jitterMs;
      const wait = this.last + gap - now;
      if (this.last && wait > 0) await Bun.sleep(wait);
      this.calls.push(Date.now());
      if (isWrite) this.writes.push(Date.now());
      try {
        return await fn();
      } finally {
        this.last = Date.now();
      }
    };
    const result = this.chain.then(task, task);
    this.chain = result.catch(() => undefined);
    return result;
  }
}

function prune(list: number[], now: number) {
  while (list.length && (list[0] as number) < now - HOUR) list.shift();
}
