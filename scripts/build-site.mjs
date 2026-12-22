import { execFileSync } from "node:child_process";
import { copyFile, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const site = join(root, "dist/site");
await mkdir(site, { recursive: true });

const [{ filename }] = JSON.parse(execFileSync(process.execPath, [
  process.env.npm_execpath, "pack", "--json", "--pack-destination", site,
], { cwd: root, encoding: "utf8" }));

await Promise.all([
  rename(join(site, filename), join(site, "flipflop.tgz")),
  copyFile(join(root, "dist/flipflop.mcpb"), join(site, "flipflop.mcpb")),
  copyFile(join(root, "site/index.html"), join(site, "index.html")),
  copyFile(join(root, "dist/editor.html"), join(site, "editor.html")),
]);
