import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startCompanion } from "./companion-process.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const portModule = new URL("../scripts/companion-port.mjs", import.meta.url).href;
const defaultPort = 43167;

function withPort(value) {
  const { COMPANION_PORT, ...env } = process.env;
  return value === undefined ? env : { ...env, COMPANION_PORT: value };
}

function readPort(value) {
  const code = `
    const result = await import(${JSON.stringify(portModule)})
      .then(({ companionPort }) => ({ companionPort }), (error) => ({ error: error.message }));
    console.log(JSON.stringify(result));
  `;
  const { stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "--eval", code], { env: withPort(value), encoding: "utf8" });
  assert.ok(stdout, stderr);
  return JSON.parse(stdout);
}

function assertNamesValue(message, value) {
  assert.match(message, /COMPANION_PORT/);
  const alone = new RegExp(`(?<![\\w.-])${value.replace(".", "\\.")}(?!\\w|\\.\\d)`);
  assert.match(message, alone, `the message names the value ${value}`);
}

for (const [name, value, expected] of [
  ["without COMPANION_PORT the port is 43167", undefined, defaultPort],
  ["an empty COMPANION_PORT means 43167", "", defaultPort],
  ["COMPANION_PORT sets the port", "43200", 43200],
  ["the highest port is accepted", "65535", 65535],
]) {
  test(name, () => assert.deepEqual(readPort(value), { companionPort: expected }));
}

for (const value of ["abc", "0", "-1", "65536", "70000", "43167.5", "43200x"]) {
  test(`COMPANION_PORT=${value} is refused with a message that names it`, () => {
    const { companionPort, error } = readPort(value);
    assert.equal(companionPort, undefined);
    assertNamesValue(error, value);
  });
}

test("a server build with a bad port, run in a copy of the repo, fails and keeps the previous build", { timeout: 60_000 }, async (t) => {
  const copy = await mkdtemp(join(tmpdir(), "flipflop-port-"));
  t.after(() => rm(copy, { recursive: true, force: true }));
  for (const name of await readdir(repo)) {
    if (![".git", "dist", "scripts"].includes(name)) await symlink(join(repo, name), join(copy, name));
  }
  await cp(join(repo, "scripts"), join(copy, "scripts"), { recursive: true });
  await mkdir(join(copy, "dist"));
  const built = join(copy, "dist/stdio.mjs");
  await writeFile(built, "the previous build\n");

  const { status, stderr } = spawnSync(process.execPath, ["scripts/build-server.mjs"], { cwd: copy, env: withPort("abc"), encoding: "utf8" });

  assert.ok(await readFile(built, "utf8") === "the previous build\n", "dist/stdio.mjs is unchanged");
  assert.ok(status > 0, `the build exits with an error, not ${status}`);
  assertNamesValue(stderr, "abc");
});

test("the built companion listens on the port of this test run", { timeout: 15_000 }, async (t) => {
  const { companionPort } = await import(portModule);
  const workspace = await mkdtemp(join(tmpdir(), "flipflop-port-circuits-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const code = await startCompanion(t, workspace);
  const response = await fetch(`http://127.0.0.1:${companionPort}/workspace`, { headers: { authorization: `Bearer ${code}` } });
  assert.equal(response.status, 200, "the companion that printed this pairing code answers");
  assert.equal(typeof (await response.json()).workspaceId, "string");
});

test("the built editor looks for the companion on the port of this test run", async () => {
  const { companionPort } = await import(portModule);
  const html = await readFile(join(repo, "dist/editor.html"), "utf8");
  const numbers = new Set(html.match(/\d+(?:e\d+)?/g).map(Number));
  assert.ok(numbers.has(companionPort), `dist/editor.html contains ${companionPort}`);
  if (companionPort !== defaultPort) assert.ok(!numbers.has(defaultPort), `dist/editor.html no longer contains ${defaultPort}`);
});
