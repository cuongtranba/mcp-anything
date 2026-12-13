import { z } from "zod";
import { Manifest } from "../src/manifest/schema.ts";

const schema = {
  ...z.toJSONSchema(Manifest, { io: "input", unrepresentable: "any" }),
  $id: "https://raw.githubusercontent.com/cuongtranba/mcp-anything/main/schema/manifest.schema.json",
  title: "mcp-anything site manifest",
};
await Bun.write(
  new URL("../schema/manifest.schema.json", import.meta.url),
  `${JSON.stringify(schema, null, 2)}\n`,
);
