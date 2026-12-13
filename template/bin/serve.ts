#!/usr/bin/env bun
// The whole CLI of this site package (serve, install, login, eval, …) comes from mcp-anything;
// it applies every command to the site in ../manifest.json.
import { runSite } from "%%corePackage%%";

await runSite(new URL("..", import.meta.url));
