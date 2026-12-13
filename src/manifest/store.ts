import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Paths } from "../paths.ts";
import { hashJson } from "../util/hash.ts";
import type { Manifest } from "./schema.ts";
import { type Issue, validateManifest } from "./validate.ts";

export const BUNDLED_SITES_DIR = new URL("../../sites", import.meta.url).pathname;

export interface LoadedSite {
  manifest: Manifest;
  source: "bundled" | "user";
  path: string;
  /** sha256 of the manifest as written (key-order independent). */
  hash: string;
  trusted: boolean;
}

export interface BrokenSite {
  path: string;
  issues: Issue[];
}

/** Loads bundled and user manifests; a user manifest overrides a bundled one with the same id. */
export class ManifestStore {
  sites: LoadedSite[] = [];
  broken: BrokenSite[] = [];

  constructor(
    private readonly p: Paths,
    private readonly bundledDir: string = BUNDLED_SITES_DIR,
  ) {}

  async load(): Promise<this> {
    const trust = await this.trustMap();
    const byId = new Map<string, LoadedSite>();
    this.broken = [];
    for (const [dir, source] of [
      [this.bundledDir, "bundled"],
      [this.p.sites, "user"],
    ] as const) {
      for (const file of await manifestFiles(dir)) {
        let raw: unknown;
        try {
          raw = await Bun.file(file).json();
        } catch (e) {
          this.broken.push({
            path: file,
            issues: [{ path: "", code: "json", message: (e as Error).message }],
          });
          continue;
        }
        const r = validateManifest(raw);
        if (!r.ok) {
          this.broken.push({ path: file, issues: r.issues });
          continue;
        }
        const hash = hashJson(raw);
        byId.set(r.manifest.site.id, {
          manifest: r.manifest,
          source,
          path: file,
          hash,
          trusted: source === "bundled" || trust[r.manifest.site.id] === hash,
        });
      }
    }
    this.sites = [...byId.values()].sort((a, b) =>
      a.manifest.site.id.localeCompare(b.manifest.site.id),
    );
    return this;
  }

  get(siteId: string): LoadedSite | undefined {
    return this.sites.find((s) => s.manifest.site.id === siteId);
  }

  /** Record that the user trusts the current content of a site's manifest. */
  async trust(siteId: string): Promise<void> {
    const site = this.get(siteId);
    if (!site) throw new Error(`no valid manifest for site "${siteId}"`);
    const map = await this.trustMap();
    map[siteId] = site.hash;
    await Bun.write(this.p.trust, `${JSON.stringify(map, null, 2)}\n`);
    site.trusted = true;
  }

  /** Write a user manifest (already validated) and trust it. */
  async write(raw: unknown, siteId: string): Promise<string> {
    const dir = join(this.p.sites, siteId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "manifest.json");
    await Bun.write(file, `${JSON.stringify(raw, null, 2)}\n`);
    const map = await this.trustMap();
    map[siteId] = hashJson(raw);
    await Bun.write(this.p.trust, `${JSON.stringify(map, null, 2)}\n`);
    await this.load();
    return file;
  }

  private async trustMap(): Promise<Record<string, string>> {
    const f = Bun.file(this.p.trust);
    return (await f.exists()) ? ((await f.json()) as Record<string, string>) : {};
  }
}

async function manifestFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const f = join(dir, e.name, "manifest.json");
    if (await Bun.file(f).exists()) out.push(f);
  }
  return out.sort();
}
