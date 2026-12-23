import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const scripts = fileURLToPath(new URL("../scripts", import.meta.url));
const workers = 4;
const { NODE_OPTIONS, NODE_TEST_CONTEXT, COMPANION_PORT, ...cleanEnv } = process.env;

const passing = "import { test } from \"node:test\";\ntest(\"passes\", () => {});\n";
const failing = "import { test } from \"node:test\";\ntest(\"breaks\", () => { throw new Error(\"broken on purpose\"); });\n";
const skipped = "import { test } from \"node:test\";\ntest.skip(\"waits\", () => {});\n";
const usesTheBuild = `import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fromPackage } from "a-package";
test("uses the build for its own port", async () => {
  assert.equal((await readFile("dist/port.txt", "utf8")).trim(), process.env.COMPANION_PORT);
});
test("uses the engine and the packages", async () => {
  assert.equal(await readFile("engine/pkg/engine.wasm", "utf8"), "engine");
  assert.equal(fromPackage, true);
});
test.skip("waits", () => {});
`;
const neverEnds = `import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { test } from "node:test";
test("waits for a program that never ends", async () => {
  const program = spawn(process.execPath, ["--eval", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  appendFileSync(process.env.STARTED, [process.pid, program.pid, ""].join("\\n"));
  await new Promise(() => setInterval(() => {}, 1000));
});
`;

async function makeRepo(t, { files, check = "true", build = "true" }) {
  const folder = await mkdtemp(join(tmpdir(), "flipflop-runner-"));
  const root = join(folder, "repo");
  const repo = { folder, root, started: () => numbersIn(join(folder, "started")) };
  t.after(async () => {
    repo.child?.kill("SIGKILL");
    for (const pid of await repo.started()) if (isRunning(pid)) process.kill(pid, "SIGKILL");
    await rm(folder, { recursive: true, force: true });
  });
  const all = {
    ".gitignore": "/node_modules\n/dist/\n/engine/pkg/\n",
    "package.json": JSON.stringify({
      type: "module",
      scripts: { check, "build:app": `echo $COMPANION_PORT >> "$BUILT" && mkdir -p dist && echo $COMPANION_PORT > dist/port.txt && ${build}` },
    }),
    "dist/port.txt": "the last build",
    "engine/pkg/engine.wasm": "engine",
    "node_modules/a-package/package.json": JSON.stringify({ name: "a-package", type: "module", exports: "./index.js" }),
    "node_modules/a-package/index.js": "export const fromPackage = true;\n",
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  await cp(scripts, join(root, "scripts"), { recursive: true });
  await mkdir(join(folder, "tmp"));
  for (const name of ["built", "started"]) await writeFile(join(folder, name), "");
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  execFileSync("git", ["add", "."], { cwd: root });
  return repo;
}

function startTests(repo, port) {
  const { folder, root } = repo;
  const env = { ...cleanEnv, TMPDIR: join(folder, "tmp"), BUILT: join(folder, "built"), STARTED: join(folder, "started") };
  const child = spawn(process.execPath, ["scripts/test.mjs"], {
    cwd: root, env: port ? { ...env, COMPANION_PORT: port } : env, stdio: ["ignore", "pipe", "pipe"],
  });
  repo.child = child;
  const run = { output: "" };
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => { run.output += text; });
  run.ended = once(child, "close").then(([status, signal]) => ({ status, signal, output: run.output }));
  return run;
}

async function runTests(t, options, port) {
  const repo = await makeRepo(t, options);
  return { ...repo, ...await startTests(repo, port).ended };
}

const numbersIn = async (file) => (await readFile(file, "utf8")).split("\n").filter(Boolean).map(Number);
const copiesIn = async ({ folder }) => (await readdir(join(folder, "tmp"))).filter((name) => name.startsWith("flipflop-test-"));

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("a run in which every test passes exits 0, counts the tests and leaves only the last build behind", async (t) => {
  const run = await runTests(t, { files: { "tests/built.test.mjs": usesTheBuild, "tests/browser/page.test.mjs": passing } });
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /tests\/built\.test\.mjs .*\b2 passed, 1 skipped/);
  assert.match(run.output, /tests\/browser\/page\.test\.mjs .*\b1 passed, 0 skipped/);
  assert.deepEqual(await readdir(join(run.root, "dist")), ["port.txt"]);
  assert.equal(await readFile(join(run.root, "dist/port.txt"), "utf8"), "the last build");
  assert.deepEqual(await copiesIn(run), []);
});

for (const [name, port, expected] of [
  ["43200", "43200", [43201, 43202, 43203, 43204]],
  ["the default port", undefined, [43168, 43169, 43170, 43171]],
]) {
  test(`a run uses the four ports after ${name}`, async (t) => {
    const run = await runTests(t, { files: { "tests/built.test.mjs": usesTheBuild } }, port);
    assert.equal(run.status, 0, run.output);
    assert.deepEqual((await numbersIn(join(run.folder, "built"))).sort(), expected);
  });
}

for (const [name, options, names] of [
  ["a test fails", { files: { "tests/a.test.mjs": passing, "tests/browser/b.test.mjs": failing } }, /tests\/browser\/b\.test\.mjs[^]*broken on purpose/],
  ["a file has only skipped tests", { files: { "tests/a.test.mjs": passing, "tests/b.test.mjs": skipped } }, /tests\/b\.test\.mjs .*\b0 passed, 1 skipped/],
  ["a file has no tests", { files: { "tests/a.test.mjs": passing, "tests/b.test.mjs": "export {};\n" } }, /FAILED +tests\/b\.test\.mjs/],
  ["every build fails", { files: { "tests/a.test.mjs": passing }, build: "false" }, /build for port/],
  ["one build fails", { files: { "tests/a.test.mjs": passing }, build: "test $COMPANION_PORT != 43202" }, /build for port 43202/],
]) {
  test(`a run exits 1 when ${name}, and says which`, async (t) => {
    const run = await runTests(t, options, "43200");
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, names);
    assert.deepEqual(await copiesIn(run), []);
  });
}

test("a run leaves out the tests that open the Mac app", async (t) => {
  const run = await runTests(t, { files: { "tests/a.test.mjs": passing, "tests/app/window.test.mjs": failing } });
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /tests\/a\.test\.mjs .*\b1 passed/);
  assert.doesNotMatch(run.output, /tests\/app\//);
});

test("a run exits 1 without a build when the check fails", async (t) => {
  const run = await runTests(t, { files: { "tests/a.test.mjs": passing }, check: "exit 3" });
  assert.equal(run.status, 1, run.output);
  assert.deepEqual(await numbersIn(join(run.folder, "built")), []);
});

test("deleted files that git still tracks do not stop a run", async (t) => {
  const repo = await makeRepo(t, { files: { "notes.txt": "gone", "tests/gone.test.mjs": failing, "tests/kept.test.mjs": passing } });
  await rm(join(repo.root, "notes.txt"));
  await rm(join(repo.root, "tests/gone.test.mjs"));
  const { status, output } = await startTests(repo).ended;
  assert.equal(status, 0, output);
  assert.match(output, /tests\/kept\.test\.mjs/);
});

async function waitFor(condition, message) {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await condition()) return;
    await sleep(50);
  }
  assert.fail(message());
}

const neverEnd = "echo $$ >> \"$STARTED\" && exec sleep 600";
const oneFile = { "tests/a.test.mjs": passing };
const oneFileTooMany = Object.fromEntries(Array.from({ length: workers + 1 }, (_, index) => [`tests/${index}.test.mjs`, neverEnds]));

for (const [name, options, programs, copies, signals] of [
  ["SIGTERM while the check runs", { files: oneFile, check: neverEnd }, 1, 0, 1],
  ["SIGTERM while the builds run", { files: oneFile, build: neverEnd }, workers, workers, 1],
  ["SIGTERM while the tests run", { files: oneFileTooMany }, workers * 2, workers, 1],
  ["SIGTERM sent again and again while the tests run", { files: oneFileTooMany }, workers * 2, workers, 20],
]) {
  test(`${name} ends the run with exit 1 and leaves no copy and no program behind`, { timeout: 60_000 }, async (t) => {
    const repo = await makeRepo(t, options);
    const run = startTests(repo);
    await waitFor(async () => (await repo.started()).length === programs, () => `the run did not get going:\n${run.output}`);
    assert.equal((await copiesIn(repo)).length, copies);

    for (let sent = 0; sent < signals; sent += 1) {
      repo.child.kill("SIGTERM");
      await sleep(1);
    }
    const { status, signal, output } = await run.ended;
    assert.deepEqual({ status, signal }, { status: 1, signal: null }, output);
    assert.deepEqual(await copiesIn(repo), []);
    const pids = await repo.started();
    assert.equal(pids.length, programs, "nothing new starts after the signal");
    await waitFor(() => !pids.some(isRunning), () => `still running: ${pids.filter(isRunning)}`);
  });
}
