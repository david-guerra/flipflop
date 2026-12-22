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
  rename(join(site, filename), join(site, "logic-sim-on-steroids.tgz")),
  copyFile(join(root, "dist/logic-sim-on-steroids.mcpb"), join(site, "logic-sim-on-steroids.mcpb")),
  copyFile(join(root, "docs/index.html"), join(site, "index.html")),
  copyFile(join(root, "dist/editor.html"), join(site, "editor.html")),
]);
