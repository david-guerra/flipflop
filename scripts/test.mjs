import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cp, mkdtemp, readdir, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { companionPort } from "./companion-port.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const browserWorkers = 4;
let failed = false;

function run(name, command, args, options) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: root, ...options, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("close", (code) => {
      const seconds = Math.round((Date.now() - started) / 1000);
      if (code !== 0) failed = true;
      console.log(`${code === 0 ? "passed" : "FAILED"}  ${name} (${seconds} s)${code === 0 ? "" : `\n${output}`}`);
      resolve(code === 0);
    });
  });
}

async function copyRepo() {
  const copy = await mkdtemp(join(tmpdir(), "flipflop-test-"));
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
  for (const path of [...files.split("\0").filter(Boolean), "engine/pkg"]) {
    await cp(join(root, path), join(copy, path), { recursive: true });
  }
  await symlink(join(root, "node_modules"), join(copy, "node_modules"));
  return copy;
}

async function browserFilesLargestFirst() {
  const folder = join(root, "tests/browser");
  const names = (await readdir(folder)).filter((name) => name.endsWith(".test.mjs"));
  const files = await Promise.all(names.map(async (name) => ({ name, size: (await stat(join(folder, name))).size })));
  return files.sort((a, b) => b.size - a.size).map(({ name }) => name);
}

async function browserWorker(port, queue) {
  const copy = await copyRepo();
  const options = { cwd: copy, env: { ...process.env, COMPANION_PORT: String(port) } };
  try {
    if (!await run(`build for port ${port}`, "npm", ["run", "build:app"], options)) return;
    while (queue.length > 0) {
      const name = queue.shift();
      await run(`browser: ${name}`, process.execPath, ["--test", `tests/browser/${name}`], options);
    }
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

for (const script of ["check", "build:app"]) {
  const { status } = spawnSync("npm", ["run", script], { cwd: root, stdio: "inherit" });
  if (status !== 0) process.exit(1);
}

const queue = await browserFilesLargestFirst();
await Promise.all([
  run("companion, MCP and repo rules", process.execPath, ["--test", "--test-concurrency=1", "tests/*.test.mjs"]),
  ...Array.from({ length: browserWorkers }, (_, index) => browserWorker(companionPort + 1 + index, queue)),
]);
process.exit(failed ? 1 : 0);
