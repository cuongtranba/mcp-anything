import type { ManifestInput } from "../src/index.ts";

const FIXTURE_ORIGIN = "http://fixture.test";

/** The fixture manifest, with its placeholder origin swapped for a real one when given. */
export async function fixtureManifest(origin = FIXTURE_ORIGIN): Promise<ManifestInput> {
  const text = await Bun.file(new URL("./fixture-site/manifest.json", import.meta.url)).text();
  return JSON.parse(text.replaceAll(FIXTURE_ORIGIN, origin));
}

/** Deep copy so a test can mutate a manifest freely. */
export function clone<T>(v: T): T {
  return structuredClone(v);
}
