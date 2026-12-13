import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { main, type SiteScope } from "./cli.ts";

/** Read a site package's name, command and site id from its package.json and manifest.json. */
export async function siteScope(dir: string | URL): Promise<SiteScope> {
  const root = typeof dir === "string" ? dir : fileURLToPath(dir);
  const pkg = (await Bun.file(join(root, "package.json")).json()) as {
    name: string;
    version?: string;
    bin?: string | Record<string, string>;
  };
  const bin =
    typeof pkg.bin === "object" && Object.keys(pkg.bin)[0]
      ? (Object.keys(pkg.bin)[0] as string)
      : pkg.name.replace(/^@[^/]+\//, "");
  const manifest = Bun.file(join(root, "manifest.json"));
  const siteId = (await manifest.exists())
    ? ((await manifest.json()) as { site?: { id?: string } }).site?.id
    : undefined;
  return {
    dir: root,
    packageName: pkg.name,
    bin,
    version: pkg.version ?? "0.0.0",
    ...(siteId ? { siteId } : {}),
  };
}

/**
 * The whole CLI of a site package. Its bin is one line:
 * `await runSite(new URL("..", import.meta.url))`. `serve` serves only that package's site.
 */
export async function runSite(
  dir: string | URL,
  argv: string[] = Bun.argv.slice(2),
): Promise<void> {
  const code = await main(argv, await siteScope(dir));
  if (code >= 0) process.exit(code);
}
