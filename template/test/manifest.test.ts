import { expect, test } from "bun:test";
import { validateManifest } from "%%corePackage%%";

// The manifest is what this package ships: an invalid one would fail for every user.
test("manifest.json is a valid mcp-anything manifest for %%id%%", async () => {
  const file = Bun.file(new URL("../manifest.json", import.meta.url));
  expect(await file.exists()).toBe(true);
  const raw = await file.json();
  expect(validateManifest(raw).issues).toEqual([]);
  expect(raw.site.id).toBe("%%id%%");
});
