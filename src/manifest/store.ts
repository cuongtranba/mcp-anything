import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Paths } from "../paths.ts";
import { hashJson } from "../util/hash.ts";
import type { Manifest } from "./schema.ts";
import { type Issue, validateManifest } from "./validate.ts";

export interface LoadedSite {
  manifest: Manifest;
  /** "package": the manifest.json of a site package (trusted, like the package's own code). */
  source: "package" | "user";
  path: string;
  /** sha256 of the manifest as written (key-order independent). */
  hash: string;
  trusted: boolean;
}

export interface BrokenSite {
  path: string;
  issues: Issue[];
}

/**
 * Loads the manifests one server serves. With a site directory (a site package, or a site repo
 * being built), that directory's manifest.json is the only site. Without one, the user manifests in
 * ~/.mcp-anything/sites are loaded and served once trusted.
 */
export class ManifestStore {
  sites: LoadedSite[] = [];
  broken: BrokenSite[] = [];

  constructor(
    private readonly p: Paths,
    private readonly siteDir?: string,
  ) {}

  async load(): Promise<this> {
    const trust = await this.trustMap();
    const files = this.siteDir
      ? [join(this.siteDir, "manifest.json")]
      : await manifestFiles(this.p.sites);
    const source = this.siteDir ? "package" : "user";
    this.sites = [];
    this.broken = [];
    for (const file of files) {
      const f = Bun.file(file);
      // A freshly scaffolded site package has no manifest until builder_write.
      if (this.siteDir && !(await f.exists())) continue;
      let raw: unknown;
      try {
        raw = await f.json();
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
      this.sites.push({
        manifest: r.manifest,
        source,
        path: file,
        hash,
        trusted: source === "package" || trust[r.manifest.site.id] === hash,
      });
    }
    this.sites.sort((a, b) => a.manifest.site.id.localeCompare(b.manifest.site.id));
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

  /**
   * Write a manifest (already validated): into the site directory when there is one, otherwise to
   * ~/.mcp-anything/sites/<id>/ and trusted.
   */
  async write(raw: unknown, siteId: string): Promise<string> {
    if (this.siteDir) {
      const other = this.sites.find((s) => s.manifest.site.id !== siteId);
      if (other)
        throw new Error(
          `${this.siteDir} is the site package for "${other.manifest.site.id}"; it cannot hold "${siteId}"`,
        );
      const file = join(this.siteDir, "manifest.json");
      await Bun.write(file, `${JSON.stringify(raw, null, 2)}\n`);
      await this.load();
      return file;
    }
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
