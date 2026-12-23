import { execFileSync, spawn } from "node:child_process";
import { cp, mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { companionPort } from "./companion-port.mjs";
import { repoFiles } from "./repo-files.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const workers = 4;
const running = new Set();
const queue = [];
let failed = false;
let stopped = false;

function endWithItsChildren(child) {
  try {
    process.kill(-child.pid);
  } catch {
    child.kill();
  }
}

function stop() {
  if (stopped) return;
  stopped = failed = true;
  running.forEach(endWithItsChildren);
}

function run(command, args, options) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...options, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    running.add(child);
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("close", (code) => {
      running.delete(child);
      resolve({ code, output });
    });
  });
}

function report(name, started, passed, details, output) {
  if (!passed) failed = true;
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(`${passed ? "passed" : "FAILED"}  ${name} (${details}${seconds} s)${passed ? "" : `\n${output}`}`);
}

async function runScript(script, name, options) {
  const started = Date.now();
  const { code, output } = await run("npm", ["run", script], options);
  report(name, started, code === 0, "", output);
  return code === 0;
}

function hasNoTests(path, output) {
  return output.split("\n").some((line) => /^(✔|ok 1 -) /.test(line) && line.includes(basename(path)));
}

async function runTestFile(path, options) {
  const started = Date.now();
  const { code, output } = await run(process.execPath, ["--test", path], options);
  const count = (kind) => Number(new RegExp(`^(?:ℹ|#) ${kind} (\\d+)$`, "m").exec(output)?.[1] ?? 0);
  report(path, started, code === 0 && count("pass") > 0 && !hasNoTests(path, output), `${count("pass")} passed, ${count("skipped")} skipped, `, output);
}

async function copyRepo(copy) {
  for (const path of [...repoFiles(root), "engine/pkg"]) {
    await cp(join(root, path), join(copy, path), { recursive: true });
  }
  await symlink(join(root, "node_modules"), join(copy, "node_modules"));
  execFileSync("git", ["init", "--quiet"], { cwd: copy });
}

async function work(port) {
  const copy = await mkdtemp(join(tmpdir(), "flipflop-test-"));
  const options = { cwd: copy, env: { ...process.env, COMPANION_PORT: String(port) } };
  try {
    await copyRepo(copy);
    if (stopped || !await runScript("build:app", `build for port ${port}`, options)) return;
    while (queue.length > 0 && !stopped) await runTestFile(queue.shift(), options);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

async function testFilesLargestFirst() {
  const paths = repoFiles(root).filter((path) => path.endsWith(".test.mjs") && !path.startsWith("tests/app/"));
  const files = await Promise.all(paths.map(async (path) => ({ path, size: (await stat(join(root, path))).size })));
  return files.sort((a, b) => b.size - a.size).map(({ path }) => path);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);
if (!await runScript("check", "check", { cwd: root }) || stopped) process.exit(1);
queue.push(...await testFilesLargestFirst());
await Promise.all(Array.from({ length: workers }, (_, index) => work(companionPort + 1 + index)));
if (queue.length > 0) failed = true;
process.exit(failed ? 1 : 0);
