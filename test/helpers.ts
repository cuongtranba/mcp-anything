import type { ManifestInput } from "../src/index.ts";

const FIXTURE_ORIGIN = "http://fixture.test";

/** The fixture manifest, with its placeholder origin swapped for a real one when given. */
export async function fixtureManifest(origin = FIXTURE_ORIGIN): Promise<ManifestInput> {
  const text = await Bun.file(new URL("./fixture-site/manifest.json", import.meta.url)).text();
  return JSON.parse(text.replaceAll(FIXTURE_ORIGIN, origin));
}

/** The fixture's auth section with a check that opens a page, as Facebook's and Reddit's do. */
export function withPageCheck<T extends { auth?: unknown }>(m: T, origin: string): T {
  const check = {
    url: `${origin}/`,
    js: "return location.pathname === '/login' ? null : { session: 'active' };",
  };
  return { ...m, auth: { ...(m.auth as object), check } };
}

/** Deep copy so a test can mutate a manifest freely. */
export function clone<T>(v: T): T {
  return structuredClone(v);
}
