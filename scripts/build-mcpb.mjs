import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const resolve = (path) => join(root, path);
const cli = fileURLToPath(new URL("./cli/cli.js", import.meta.resolve("@anthropic-ai/mcpb/cli")));
const manifest = "server/manifest.json";
const pkg = JSON.parse(await readFile(resolve("package.json"), "utf8"));
const { name, version } = JSON.parse(await readFile(resolve(manifest), "utf8"));
if (name !== pkg.name || version !== pkg.version) {
  throw new Error("The MCP bundle manifest and npm package must use the same name and version.");
}

const staging = await mkdtemp(join(tmpdir(), "logic-sim-mcpb-"));
try {
  await mkdir(join(staging, "server"));
  await Promise.all([
    copyFile(resolve(manifest), join(staging, "manifest.json")),
    copyFile(resolve("LICENSE"), join(staging, "LICENSE")),
    copyFile(resolve("dist/stdio.mjs"), join(staging, "server", "stdio.mjs")),
    copyFile(resolve("dist/index.html"), join(staging, "server", "index.html")),
  ]);
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { stdio: "inherit" });
  run("validate", join(staging, "manifest.json"));
  run("pack", staging, resolve(`dist/${name}.mcpb`));
} finally {
  await rm(staging, { recursive: true, force: true });
}
