import { expect, test } from "bun:test";
import { type McpaError, SiteLimiter } from "../src/index.ts";

const limits = (o: Partial<ConstructorParameters<typeof SiteLimiter>[0]> = {}) => ({
  minIntervalMs: 0,
  jitterMs: 0,
  maxPerHour: 100,
  maxWritesPerHour: 100,
  ...o,
});

test("calls to one site never overlap and keep the minimum interval", async () => {
  const lim = new SiteLimiter(limits({ minIntervalMs: 150 }));
  const spans: [number, number][] = [];
  const job = () =>
    lim.run(false, async () => {
      const start = Date.now();
      await Bun.sleep(20);
      spans.push([start, Date.now()]);
    });
  await Promise.all([job(), job(), job()]);
  for (let i = 1; i < spans.length; i++) {
    const [prevStart, prevEnd] = spans[i - 1] as [number, number];
    const [start] = spans[i] as [number, number];
    expect(start).toBeGreaterThanOrEqual(prevEnd);
    expect(start - prevStart).toBeGreaterThanOrEqual(150);
  }
});

test("the hourly write cap rejects further writes but still allows reads", async () => {
  const lim = new SiteLimiter(limits({ maxWritesPerHour: 2 }));
  await lim.run(true, async () => 1);
  await lim.run(true, async () => 2);
  const err = await lim.run(true, async () => 3).catch((e) => e);
  expect((err as McpaError).errorClass).toBe("RATE_LIMITED");
  expect(await lim.run(false, async () => "read")).toBe("read");
});
