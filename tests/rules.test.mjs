import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repo = fileURLToPath(new URL("../", import.meta.url));
const script = join(repo, "scripts/check-rules.mjs");

async function writeFiles(root, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

async function makeRepo(t, files) {
  const root = await mkdtemp(join(tmpdir(), "flipflop-rules-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  await writeFiles(root, files);
  return root;
}

function checkRules(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: "utf8" });
  if (status === 0) {
    assert.equal(stderr, "", "a run without problems prints nothing to stderr");
    return [];
  }
  const output = stdout + stderr;
  assert.equal(status, 1, output);
  const problems = output.split("\n").filter(Boolean).map((text) => {
    const [, path, line, message] = /^(.+?):(\d+) (.+)$/.exec(text) ?? [];
    assert.ok(message, `every line reads "<path>:<line> <message>", but the output was:\n${output}`);
    return { path, line: Number(line), message };
  });
  assert.ok(problems.length > 0, "a run that exits 1 names a problem");
  return problems;
}

const places = (problems) => problems.map(({ path, line }) => `${path}:${line}`).sort();
const problemsIn = (problems, path) => problems.filter((problem) => problem.path === path);
const slug = (name) => name.replace(/[^\w]+/g, "-").replace(/^-|-$/g, "");
const samplePath = (kind, name) => `site/samples/${slug(name)}.${kind}`;

const comments = {
  ts: [
    ["a comment on its own line", 2, "export const a = 1;", "// why", "export const b = 2;"],
    ["a comment after code", 2, "export const a = 1;", "export const b = 2; // why", "export const c = 3;"],
    ["a comment on a last line without a line break", 2, "export const a = 1;", "// why"],
    ["an empty comment", 2, "export const a = 1;", "//", "export const b = 2;"],
    ["a file with only a comment", 1, "// why"],
    ["a block comment between arguments", 1, "export const a = Math.max(1, /* why */ 2);"],
    ["a block comment over several lines", 2, "export const a = 1;", "/*", "  why", "*/", "export const b = 2;"],
    ["a doc comment", 1, "/** Why. */", "export const a = 1;"],
    ["a doc comment on a field", 2, "export interface A {", "  /** Why. */", "  b: string;", "}"],
    ["a ts-expect-error", 1, "// @ts-expect-error", "export const a: string = 1;"],
    ["a triple-slash reference", 1, "/// <reference types=\"node\" />", "export const a = 1;"],
    ["a comment in an empty function", 2, "export function a() {", "  // why", "}"],
    ["a comment in an empty catch", 2, "export function a(b: () => void) {", "  try { b(); } catch { /* why */ }", "}"],
    ["a comment in an empty argument list", 1, "export const a = Date.now(/* why */);"],
    ["a comment after the last item of a list", 3, "export const a = [", "  1,", "  // why", "];"],
    ["a comment in a type", 1, "export type A = string | /* why */ number;"],
    ["a comment after an address in a string", 1, "export const a = \"https://example.org\"; // why"],
    ["a comment after an address in a template string", 1, "export const a = `https://example.org`; // why"],
    ["a comment in the code part of a template string", 1, "export const a = `https://${/* why */ location.host}`;"],
    ["a comment after a regex that matches comments", 1, "export const a = /\\/\\/|\\/\\*/; // why"],
    ["a comment after a division", 1, "export const a = 8 / 4 / 2; // why"],
    ["a comment below the first line of a program", 2, "#!/usr/bin/env node", "// why", "export const a = 1;"],
  ],
  tsx: [
    ["a JSX comment", 2, "export const a = <p>", "  {/* why */}", "</p>;"],
    ["a JSX comment over several lines", 3, "export const a = <p>", "  Text", "  {/*", "    why", "  */}", "</p>;"],
    ["a line comment between attributes", 2, "export const a = <p", "  // why", "  title=\"b\"", "/>;"],
    ["a block comment beside an attribute", 1, "export const a = <p title=\"b\" /* why */ />;"],
    ["a comment beside a value in braces", 1, "export const a = <p>{1 /* why */}</p>;"],
    ["a comment below text that looks like one", 2, "export const a = <p>Use // here</p>;", "// why"],
    ["a comment after text with an apostrophe", 1, "export const a = <p>Don't</p>; // why"],
  ],
  mjs: [
    ["a comment on its own line", 1, "// why", "export const a = 1;"],
    ["a comment after code", 1, "export const a = 1; // why"],
    ["a doc comment over several lines", 2, "export const a = 1;", "/**", " * @type {number}", " */", "export const b = 2;"],
    ["a comment below the first line of a program", 2, "#!/usr/bin/env node", "// why", "export const a = 1;"],
  ],
  css: [
    ["a comment on its own line", 1, "/* why */", "a { color: red; }"],
    ["a comment after a declaration", 2, "a {", "  color: red; /* why */", "}"],
    ["a comment inside a value", 1, "a { margin: 0 /* why */ 1px; }"],
    ["a comment in an empty rule", 1, "a { /* why */ }"],
    ["a comment over several lines", 2, "a { color: red; }", "/*", " * why", " */", "b { color: red; }"],
    ["a comment after an address", 1, "a { background: url(https://example.org/a.png); /* why */ }"],
    ["a comment after text that looks like one", 1, "a::before { content: \"/* text */\"; /* why */ }"],
  ],
  html: [
    ["a comment on its own line", 2, "<!doctype html>", "<!-- why -->", "<p>Text</p>"],
    ["a comment after an element", 2, "<!doctype html>", "<p>Text</p> <!-- why -->"],
    ["a comment over several lines", 2, "<!doctype html>", "<!--", "  why", "-->", "<p>Text</p>"],
    ["a line comment in a script", 4, "<!doctype html>", "<script>", "  const a = 1;", "  // why", "</script>"],
    ["a block comment in a script", 3, "<!doctype html>", "<script>", "  const a = /* why */ 1;", "</script>"],
    ["a comment in a style", 3, "<!doctype html>", "<style>", "  /* why */", "  a { color: red; }", "</style>"],
  ],
  svg: [
    ["a comment", 2, "<svg xmlns=\"http://www.w3.org/2000/svg\">", "  <!-- why -->", "</svg>"],
    ["a comment in a style", 2, "<svg xmlns=\"http://www.w3.org/2000/svg\">", "  <style>/* why */ path { fill: red; }</style>", "</svg>"],
  ],
  rs: [
    ["a comment on its own line", 2, "pub fn a() {}", "// why", "pub fn b() {}"],
    ["a comment after code", 1, "pub fn a() {} // why", "pub fn b() {}"],
    ["a block comment between arguments", 1, "pub fn a(b: u8, /* why */ c: u8) -> u8 { b + c }"],
    ["a block comment over several lines", 2, "pub fn a() {}", "/*", "  why", "*/", "pub fn b() {}"],
    ["a block comment around another one", 1, "/* why", "  /* inner */", "  // still the same comment", "*/", "pub fn a() {}"],
    ["a doc comment", 1, "/// Why.", "pub fn a() {}"],
    ["a doc comment for the whole file", 1, "//! Why.", "pub fn a() {}"],
    ["a block doc comment", 1, "/** Why. */", "pub fn a() {}"],
    ["a block doc comment for the whole file", 1, "/*! Why. */", "pub fn a() {}"],
    ["a comment after an address in a string", 1, "pub const A: &str = \"https://example.org\"; // why"],
    ["a comment after a string with an escaped quote", 1, "pub const A: &str = \"b\\\"\"; // why"],
    ["a comment after a raw string with a quote in it", 1, "pub const A: &str = r#\"b \" // c\"#; // why"],
    ["a comment after a raw string that ends in a backslash", 1, "pub const A: &str = r\"C:\\\"; // why"],
    ["a comment after a double quote character", 1, "pub const A: char = '\"'; // why"],
    ["a comment after an escaped quote character", 1, "pub const A: char = '\\''; // why"],
    ["a comment after a lifetime", 1, "pub fn a<'a>(b: &'a str) -> &'a str { b } // why"],
  ],
  yml: [
    ["a comment on its own line", 1, "# why", "a: 1"],
    ["an indented comment", 2, "a:", "  # why", "  b: 1"],
    ["a comment after a value", 1, "a: 1 # why", "b: 2"],
    ["a comment after a quoted string with a hash", 1, "a: \"b # c\" # why"],
    ["a comment after a word with a hash", 1, "a: b#c # why"],
    ["a comment after a word with an apostrophe", 1, "a: Don't stop # why"],
    ["a comment below a block of text", 3, "a: |", "  Issue # 5", "# why", "b: 1"],
  ],
  toml: [
    ["a comment on its own line", 1, "# why", "a = 1"],
    ["a comment after a value", 1, "a = 1 # why", "b = 2"],
    ["a comment without a space before it", 1, "a = 1# why"],
    ["a comment after a heading", 1, "[a] # why", "b = 1"],
    ["a comment inside a list", 2, "a = [", "  1, # why", "]"],
    ["a comment after a string with a hash", 1, "a = \"b # c\" # why"],
    ["a comment after a literal string that ends in a backslash", 1, "a = 'C:\\' # why"],
    ["a comment below a string over several lines", 4, "a = \"\"\"", "# text", "\"\"\"", "# why"],
  ],
};

const lookalikes = {
  ts: [
    ["an address in a string", "export const a = \"https://example.org\";", "export const b = 'https://example.org';"],
    ["a block comment in a string", "export const a = \"/* text */\";"],
    ["slashes after an escaped quote", "export const a = \"b \\\" // c\";"],
    ["an address in a template string", "export const a = `https://${location.host}/b`;"],
    ["a template string inside another", "export const a = `${location.port ? `//${location.host}` : \"/*\"} // b`;"],
    ["a template string over several lines", "export const a = `", "// text", "/* text */", "`;"],
    ["a regex that matches comments", "export const a = /\\/\\/|\\/\\*/;"],
    ["a regex with a slash and a star in brackets", "export const a = (b: string) => /[/*]/.test(b);"],
    ["a regex with quotes, then an address", "export const a = [/[\"'`]/, \"https://example.org\"];"],
    ["two divisions", "export const a = 8 / 4 / 2;"],
    ["the first line of a program", "#!/usr/bin/env node", "export const a = 1;"],
  ],
  tsx: [
    ["slashes and stars in text", "export const a = <p>Use // for a line and /* */ for a block</p>;"],
    ["slashes in text with an apostrophe", "export const a = <p>Don't // stop</p>;"],
    ["slashes in text between values", "export const a = <p>{1} // {2}</p>;"],
    ["slashes at the start of a line of text", "export const a = <p>", "  // text", "</p>;"],
    ["an address in an attribute", "export const a = <a href=\"https://example.org\">b</a>;"],
  ],
  mjs: [
    ["the first line of a program", "#!/usr/bin/env node", "export const a = 1;"],
    ["an address in a string", "export const a = \"https://example.org\";"],
    ["a regex that matches comments", "export const a = /\\/\\/|\\/\\*/;"],
  ],
  css: [
    ["an address without quotes", "a { background: url(https://example.org/a.png); }"],
    ["an address in quotes", "a { background: url(\"https://example.org/a.png\"); }"],
    ["a comment in content", "a::before { content: \"/* */\"; }", "a::after { content: '/* */'; }"],
    ["a comment after an escaped quote", "a::before { content: \"\\\"/* */\"; }"],
  ],
  html: [
    ["an address in a link", "<!doctype html>", "<a href=\"https://example.org\">Text</a>"],
    ["slashes and stars in text", "<!doctype html>", "<p>Don't use // or /* */ here</p>"],
    ["an address in a script tag", "<!doctype html>", "<script src=\"https://example.org/a.js\"></script>"],
    ["text in a script", "<!doctype html>", "<script>", "  const a = [\"https://example.org\", \"/* text */\"];", "</script>"],
    ["text in a style", "<!doctype html>", "<style>", "  a::before { content: \"/* */\"; background: url(https://example.org/a.png); }", "</style>"],
  ],
  svg: [
    ["the address of the format", "<svg xmlns=\"http://www.w3.org/2000/svg\">", "  <text>// and /* */</text>", "</svg>"],
  ],
  rs: [
    ["slashes and stars in a string", "pub const A: &str = \"https://example.org /* text */\";"],
    ["slashes after an escaped quote", "pub const A: &str = \"b \\\" // c\";"],
    ["a string over several lines", "pub const A: &str = \"", "// text", "\";"],
    ["a raw string", "pub const A: &str = r#\"b \" // c /* d */\"#;"],
    ["a raw string that ends in a backslash, then an address", "pub const A: [&str; 2] = [r\"C:\\\", \"https://example.org\"];"],
    ["a double quote character, then an address", "pub const A: (char, &str) = ('\"', \"https://example.org\");"],
    ["an escaped quote character, then an address", "pub const A: (char, &str) = ('\\'', \"https://example.org\");"],
    ["a lifetime, then an address", "pub fn a<'a>(_b: &'a str) -> &'a str { \"https://example.org\" }"],
    ["attributes", "#![allow(dead_code)]", "#[derive(Debug)]", "pub struct A;"],
  ],
  yml: [
    ["a hash in double quotes", "a: \"b # c\""],
    ["a hash after an escaped quote", "a: \"b \\\" # c\""],
    ["a hash in single quotes", "a: 'b # c'"],
    ["a hash after a doubled single quote", "a: 'it''s # b'"],
    ["a hash inside a word", "a: b#c", "d: https://example.org/page#part"],
    ["a hash in a block of text", "a: |", "  Issue # 5", "  # 6", "b: 1"],
  ],
  toml: [
    ["a hash in double quotes", "a = \"b # c\""],
    ["a hash after an escaped quote", "a = \"b \\\" # c\""],
    ["a hash in single quotes", "a = 'b # c'"],
    ["a hash in a string over several lines", "a = \"\"\"", "# text", "\"\"\"", "b = '''", "# text", "'''"],
  ],
};

test("every kind of comment is reported on the line where it starts", async (t) => {
  const rows = Object.entries(comments).flatMap(([kind, cases]) =>
    cases.map(([name, line, ...lines]) => ({ kind, name, line, path: samplePath(kind, name), text: lines.join("\n") })));
  const problems = checkRules(await makeRepo(t, Object.fromEntries(rows.map(({ path, text }) => [path, text]))));
  for (const { kind, name, line, path } of rows) {
    await t.test(`.${kind}: ${name}`, () => {
      const found = problemsIn(problems, path);
      assert.deepEqual(places(found), [`${path}:${line}`]);
      assert.match(found[0].message, /comment/);
    });
  }
});

test("text that only looks like a comment is allowed", async (t) => {
  const rows = Object.entries(lookalikes).flatMap(([kind, cases]) =>
    cases.map(([name, ...lines]) => ({ kind, name, path: samplePath(kind, name), text: `${lines.join("\n")}\n` })));
  const problems = checkRules(await makeRepo(t, Object.fromEntries(rows.map(({ path, text }) => [path, text]))));
  for (const { kind, name, path } of rows) {
    await t.test(`.${kind}: ${name}`, () => assert.deepEqual(problemsIn(problems, path), []));
  }
});

test("other kinds of files may contain comments", async (t) => {
  const root = await makeRepo(t, {
    ".gitignore": "# build output\n/dist/\n",
    "README.md": "<!-- note -->\n# Title\n\n```ts\n// example\n```\n",
    "data.json": "{ \"a\": \"// text\" }\n",
    "LICENSE": "// text\n",
    "Cargo.lock": "# This file is generated.\nversion = 4\n",
  });
  assert.deepEqual(checkRules(root), []);
});

const borders = [
  {
    part: "engine",
    may: ["engine/types"],
    mayNot: ["format/checks", "editor/model/layout", "editor/shapes/pins", "companion/protocol", "companion/workspace", "mcp/tools", "desktop/window", "storage/folder", "tests/helpers", "scripts/build", "site/page"],
  },
  {
    part: "format",
    may: ["format/checks", "engine/types"],
    mayNot: ["editor/model/layout", "editor/shapes/pins", "companion/protocol", "companion/workspace", "mcp/tools", "desktop/window", "storage/folder", "tests/helpers", "scripts/build", "site/page"],
  },
  {
    part: "editor",
    may: ["editor/model/layout", "editor/shapes/pins", "engine/types", "format/checks", "companion/protocol"],
    mayNot: ["companion/workspace", "companion/protocol-tools", "mcp/tools", "desktop/window", "storage/folder", "tests/helpers", "scripts/build", "site/page"],
  },
  {
    part: "companion",
    may: ["companion/workspace", "engine/types", "format/checks"],
    mayNot: ["editor/model/layout", "editor/shapes/pins", "mcp/tools", "desktop/window", "storage/folder", "tests/helpers", "scripts/build", "site/page"],
  },
  {
    part: "mcp",
    may: ["mcp/tools", "engine/types", "format/checks", "companion/protocol", "companion/workspace", "editor/shapes/pins", "storage/folder"],
    mayNot: ["editor/model/layout", "editor/shapes-old/pins", "desktop/window", "tests/helpers", "scripts/build", "site/page"],
  },
  {
    part: "storage",
    may: ["storage/folder", "engine/types"],
    mayNot: ["format/checks", "editor/model/layout", "editor/shapes/pins", "companion/protocol", "companion/workspace", "mcp/tools", "desktop/window", "tests/helpers", "scripts/build", "site/page"],
  },
  {
    part: "desktop",
    may: ["desktop/window", "storage/folder", "mcp/tools"],
    mayNot: ["engine/types", "format/checks", "editor/model/layout", "editor/shapes/pins", "companion/protocol", "companion/workspace", "tests/helpers", "scripts/build", "site/page"],
  },
];
const modules = Object.fromEntries(borders.flatMap(({ may, mayNot }) => [...may, ...mayNot])
  .map((module) => [`${module}.ts`, "export const value = 1;\nexport type Value = number;\n"]));

function assertBorder(problems, path, line, module) {
  const part = path.split("/")[0];
  const found = problemsIn(problems, path);
  assert.deepEqual(places(found), [`${path}:${line}`]);
  assert.match(found[0].message, new RegExp(`\\b${part}\\b`), "the message names the importing part");
  assert.ok(found[0].message.includes(module), `the message names ${module}: ${found[0].message}`);
}

test("each part imports only from the parts it may use", async (t) => {
  const importer = (part, module) => `${part}/uses-${slug(module)}.ts`;
  const files = { ...modules };
  for (const { part, may, mayNot } of borders) {
    for (const module of [...may, ...mayNot]) {
      files[importer(part, module)] = [
        "import { readFile } from \"node:fs/promises\";",
        `import { value } from "../${module}";`,
        "export const used = [readFile, value];",
      ].join("\n");
    }
  }
  const problems = checkRules(await makeRepo(t, files));
  for (const { part, may, mayNot } of borders) {
    for (const module of may) {
      await t.test(`${part} may import ${module}`, () => assert.deepEqual(problemsIn(problems, importer(part, module)), []));
    }
    for (const module of mayNot) {
      await t.test(`${part} may not import ${module}`, () => assertBorder(problems, importer(part, module), 2, module));
    }
  }
});

test("every way to import across a border is reported", async (t) => {
  const rows = [
    ["names", "editor/names.ts", "companion/workspace", "import { value } from \"../companion/workspace\";"],
    ["single quotes", "editor/single-quotes.ts", "companion/workspace", "import { value } from '../companion/workspace';"],
    ["a default", "editor/default.ts", "companion/workspace", "import value from \"../companion/workspace\";"],
    ["everything", "editor/everything.ts", "companion/workspace", "import * as all from \"../companion/workspace\";"],
    ["no names", "editor/no-names.ts", "companion/workspace", "import \"../companion/workspace\";"],
    ["import type", "editor/import-type.ts", "companion/workspace", "import type { Value } from \"../companion/workspace\";"],
    ["a type among names", "editor/inline-type.ts", "companion/workspace", "import { type Value } from \"../companion/workspace\";"],
    ["export names", "editor/export-names.ts", "companion/workspace", "export { value } from \"../companion/workspace\";"],
    ["export everything", "editor/export-all.ts", "companion/workspace", "export * from \"../companion/workspace\";"],
    ["export type", "editor/export-type.ts", "companion/workspace", "export type { Value } from \"../companion/workspace\";"],
    ["a dynamic import", "editor/dynamic.ts", "companion/workspace", "export const load = () => import(\"../companion/workspace\");"],
    ["a dynamic import in backquotes", "editor/backquotes.ts", "companion/workspace", "export const load = () => import(`../companion/workspace`);"],
    ["an import inside a type", "editor/type-query.ts", "companion/workspace", "export type A = import(\"../companion/workspace\").Value;"],
    ["a typeof import", "editor/typeof.ts", "companion/workspace", "export type A = typeof import(\"../companion/workspace\");"],
    ["a file ending", "editor/file-ending.ts", "companion/workspace", "import { value } from \"../companion/workspace.ts\";"],
    ["a Vite suffix", "editor/suffix.ts", "companion/workspace", "import Worker from \"../companion/workspace?worker\";"],
    ["a detour", "editor/detour.ts", "companion/workspace", "import { value } from \"./model/../../companion/workspace\";"],
    ["a deeper folder", "editor/engine/deeper/file.ts", "companion/workspace", "import { value } from \"../../../companion/workspace\";"],
    ["a component", "editor/component.tsx", "companion/workspace", "import { value } from \"../companion/workspace\";"],
    ["a plain script", "mcp/plain.mjs", "editor/model/layout", "import { value } from \"../editor/model/layout\";"],
    ["a unit test", "editor/model/layout.test.ts", "companion/workspace", "import { value } from \"../../companion/workspace\";"],
    ["a unit test that uses the test helpers", "format/checks.test.ts", "tests/helpers", "import { value } from \"../tests/helpers\";"],
    ["@/ from the engine", "engine/alias.ts", "editor/shapes/pins", "import { value } from \"@/shapes/pins\";"],
    ["@/ from the format", "format/alias.ts", "editor/shapes/pins", "export type A = import(\"@/shapes/pins\").Value;"],
    ["@/ from the companion", "companion/alias.ts", "editor/model/layout", "export const load = () => import(\"@/model/layout\");"],
    ["@/ from the MCP tools", "mcp/alias.ts", "editor/model/layout", "export * from \"@/model/layout\";"],
    ["@/ that leaves the editor", "editor/alias.ts", "companion/workspace", "import { value } from \"@/../companion/workspace\";"],
    ["import with require", "editor/require.ts", "companion/workspace", "import workspace = require(\"../companion/workspace\");"],
    ["a worker", "editor/worker.ts", "companion/workspace", "export const worker = new Worker(new URL(\"../companion/workspace.ts\", import.meta.url));"],
    ["a Vite glob", "editor/glob.ts", "companion/", "export const all = import.meta.glob(\"../companion/*.ts\");"],
    ["a path from the root", "editor/from-root.ts", "companion/workspace", "import { value } from \"/companion/workspace\";"],
    ["CSS in quotes", "editor/quotes.css", "companion/workspace", "@import \"../companion/workspace.css\";"],
    ["CSS in single quotes", "editor/single-quotes.css", "companion/workspace", "@import '../companion/workspace.css';"],
    ["CSS with url()", "editor/url.css", "companion/workspace", "@import url(../companion/workspace.css);"],
    ["CSS with url() and quotes", "editor/url-quotes.css", "companion/workspace", "@import url(\"../companion/workspace.css\") screen;"],
    ["CSS from the root", "editor/from-root.css", "companion/workspace", "@import \"/companion/workspace.css\";"],
    ["a script in a page", "editor/script.html", "companion/workspace", "<script type=\"module\" src=\"../companion/workspace.ts\"></script>"],
    ["a script in a page from the root", "editor/from-root.html", "companion/workspace", "<script type=\"module\" src=\"/companion/workspace.ts\"></script>"],
    ["a link in a page", "mcp/viewer/link.html", "editor/model/layout", "<link rel=\"stylesheet\" href=\"../../editor/model/layout.css\">"],
    ["a Cargo dependency", "engine/Cargo.toml", "storage", "flipflop-storage = { path = \"../storage\" }"],
    ["a Cargo dependency with other settings", "desktop/Cargo.toml", "engine", "engine = { version = \"1\", path=\"../engine\", features = [] }"],
    ["a Cargo dependency in single quotes", "companion/Cargo.toml", "desktop", "desktop = { path = '../desktop' }"],
    ["a Cargo dependency under its own heading", "storage/Cargo.toml", "desktop", "path = \"../desktop\""],
    ["a Cargo dependency of the MCP tools on the Mac app", "mcp/Cargo.toml", "desktop", "flipflop = { path = \"../desktop\" }"],
  ];
  const root = await makeRepo(t, { ...modules, ...Object.fromEntries(rows.map(([, path, , text]) => [path, `${text}\n`])) });
  const problems = checkRules(root);
  for (const [name, path, module] of rows) {
    await t.test(name, () => assertBorder(problems, path, 1, module));
  }
});

test("an import written over several lines is reported once, on one of its lines", async (t) => {
  const root = await makeRepo(t, {
    ...modules,
    "editor/long.ts": "import {\n  value,\n  type Value,\n} from \"../companion/workspace\";\nexport const a: Value = value;\n",
  });
  const problems = checkRules(root);
  assert.equal(problems.length, 1);
  assert.ok(problems[0].line <= 4, `line ${problems[0].line} is part of the import`);
  assertBorder(problems, "editor/long.ts", problems[0].line, "companion/workspace");
});

test("allowed imports are not reported", async (t) => {
  const rows = [
    ["a package", "engine/package.ts", "import { z } from \"zod\";"],
    ["a package whose name starts with @", "engine/scoped.ts", "import { McpServer } from \"@modelcontextprotocol/server\";"],
    ["a Node module", "format/node.ts", "import { readFile } from \"node:fs/promises\";"],
    ["a file at the root", "mcp/manifest.ts", "import manifest from \"../package.json\";"],
    ["a file at the root from a deeper folder", "editor/model/manifest.ts", "import manifest from \"../../package.json\";"],
    ["the part itself", "editor/renderer/draw.ts", "import { value } from \"../model/layout\";"],
    ["the part itself through @/", "editor/renderer/alias.tsx", "import { value } from \"@/model/layout\";"],
    ["the part itself from a folder named like another part", "editor/engine/core.ts", "import { value } from \"../model/layout\";"],
    ["the part itself by its full name", "companion/full-name.ts", "import { value } from \"../companion/workspace\";"],
    ["the companion protocol with a file ending", "editor/protocol-ending.ts", "import { value } from \"../companion/protocol.ts\";"],
    ["the companion protocol as a type", "editor/protocol-type.ts", "export type A = import(\"../companion/protocol\").Value;"],
    ["the companion protocol in a unit test", "editor/model/protocol.test.ts", "import { value } from \"../../companion/protocol\";"],
    ["the editor shapes through @/", "mcp/viewer/shapes.ts", "import { value } from \"@/shapes/pins\";"],
    ["an engine file with a Vite suffix", "editor/wasm.ts", "import wasm from \"../engine/pkg/engine_bg.wasm?inline\";"],
    ["the part itself with require", "editor/own-require.ts", "import layout = require(\"./model/layout\");"],
    ["the part's own worker", "editor/own-worker.ts", "export const worker = new Worker(new URL(\"./model/layout.ts\", import.meta.url));"],
    ["a Vite glob in the part itself", "editor/own-glob.ts", "export const all = import.meta.glob(\"./model/*.ts\");"],
    ["the part itself from the root", "editor/own-from-root.ts", "import { value } from \"/editor/model/layout\";"],
    ["an example", "editor/example.ts", "import cpu from \"../examples/4-bit-cpu/4-bit CPU.json\";"],
    ["an address on the companion", "editor/address.ts", "export const load = () => fetch(\"/circuits/left-out\");"],
    ["an address on the web", "editor/web.ts", "export const load = () => fetch(\"https://example.org/companion/workspace\");"],
    ["the part's own styles", "editor/own.css", "@import \"./model/layout.css\";", "@import url(model/layout.css);"],
    ["a package in CSS", "editor/package.css", "@import \"tailwindcss\";"],
    ["an allowed part in CSS", "mcp/viewer/shapes.css", "@import \"../../editor/shapes/pins.css\";"],
    ["an address in CSS", "editor/web.css", "@import url(https://example.org/companion/workspace.css);"],
    ["the part's own files in a page", "editor/own.html", "<link rel=\"stylesheet\" href=\"own.css\">", "<script type=\"module\" src=\"./main.tsx\"></script>"],
    ["an allowed part in a page", "mcp/viewer/shapes.html", "<script type=\"module\" src=\"../../editor/shapes/pins.ts\"></script>"],
    ["addresses in a page", "editor/addresses.html", "<a href=\"/circuits/left-out\">Text</a>", "<a href=\"https://example.org/companion/workspace\">Text</a>"],
    ["an allowed part in Cargo", "storage/Cargo.toml", "[dependencies]", "engine = { path = \"../engine\" }", "regex = \"1\""],
    ["the folder rules in Cargo", "mcp/Cargo.toml", "[dependencies]", "flipflop-storage = { path = \"../storage\" }"],
    ["the part's own files in Cargo", "desktop/Cargo.toml", "[[bin]]", "name = \"flipflop\"", "path = \"src/main.rs\"", "[dependencies]", "flipflop-storage = { path = \"../storage\" }", "flipflop-mcp = { path = \"../mcp\" }"],
    ["text that reads like an import", "editor/text.ts", "export const a = 'import { value } from \"../companion/workspace\";';"],
  ];
  const files = { ...modules, "package.json": "{}\n", ...Object.fromEntries(rows.map(([, path, ...lines]) => [path, `${lines.join("\n")}\n`])) };
  const problems = checkRules(await makeRepo(t, files));
  for (const [name, path] of rows) {
    await t.test(name, () => assert.deepEqual(problemsIn(problems, path), []));
  }
});

test("files outside the seven parts may import from anywhere", async (t) => {
  const everything = (prefix) => ["engine/types", "format/checks", "editor/model/layout", "companion/workspace", "mcp/tools", "storage/folder", "desktop/window", "tests/helpers", "scripts/build", "site/page"]
    .map((module) => `import "${prefix}${module}";`).join("\n");
  const root = await makeRepo(t, {
    ...modules,
    "vite.config.ts": everything("./"),
    "tests/all.test.mjs": everything("../"),
    "scripts/all.mjs": everything("../"),
    "site/all.ts": everything("../"),
    "examples/all.ts": everything("../"),
  });
  assert.deepEqual(checkRules(root), []);
});

test("a path that starts with the name of a part, which reads like a package, does not type-check", () => {
  const { config } = ts.readConfigFile(join(repo, "tsconfig.json"), ts.sys.readFile);
  const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, repo);
  const isFound = (path) => Boolean(ts.resolveModuleName(path, join(repo, "companion/workspace.ts"), options, ts.sys).resolvedModule);
  assert.equal(isFound("../mcp/companion-client"), true);
  assert.equal(isFound("mcp/companion-client"), false);
});

async function assertAllowed(t, text, allowed, refused) {
  const problems = checkRules(await makeRepo(t, Object.fromEntries([...allowed, ...refused].map((path) => [path, text]))));
  for (const path of allowed) {
    await t.test(`${path} is allowed`, () => assert.deepEqual(problemsIn(problems, path), []));
  }
  for (const path of refused) {
    await t.test(`${path} is reported`, () => assert.equal(problemsIn(problems, path).length, 1));
  }
}

test("only the five agreed Markdown files are allowed", (t) => assertAllowed(t, "# Title\n",
  ["README.md", "AGENTS.md", "CLAUDE.md", "GLOSSARY.md", "DECISIONS.md"],
  ["PLAN.md", "docs/plan.md", "editor/README.md", "local/AGENTS.md", ".github/pull_request_template.md"]));

test("a file the check can't read is reported", (t) => assertAllowed(t, "text\n",
  ["LICENSE", ".gitignore", "Cargo.lock", "desktop/icons/icon.icns", "desktop/icons/icon.png"],
  ["desktop/icons/other.png", "desktop/icon.png", "site/icon.png", "icons/icon.icns", "editor/a.js", "editor/a.jsx", "editor/a.mts", "editor/a.cjs", "scripts/a.sh", ".github/a.yaml", "notes.txt", "notes.mdx", "notes.markdown", "notes.MD"]));

test("pages are allowed only in the editor, the MCP tools and the site", (t) => assertAllowed(t, "<!doctype html>\n<p>Text</p>\n",
  ["editor/page.html", "mcp/viewer/page.html", "site/page.html"],
  ["page.html", "docs/page.html", "companion/page.html", "examples/page.html", "tests/browser/page.html"]));

test("a test file that no command would run is reported", (t) => assertAllowed(t, "export const a = 1;\n",
  ["editor/a.test.ts", "scripts/deeper/a.test.ts", "tests/a.test.ts", "tests/a.test.mjs", "tests/app/a.test.mjs", "tests/browser/a.test.mjs", "tests/helpers.mjs"],
  ["editor/a.test.tsx", "tests/browser/a.test.tsx", "editor/a.spec.ts", "tests/a.spec.ts", "a.test.mjs", "scripts/a.test.mjs", "tests/deeper/a.test.mjs", "tests/app/deeper/a.test.mjs", "tests/browser/deeper/a.test.mjs"]));

test("JSON with a comment in it is reported, plain JSON is not", async (t) => {
  const problems = checkRules(await makeRepo(t, {
    "tsconfig.json": "{\n  // why\n  \"include\": []\n}\n",
    "editor/block.json": "{ \"a\": /* why */ 1 }\n",
    "editor/plain.json": "{ \"a\": \"// text /* text */\" }\n",
  }));
  assert.deepEqual(problems.map(({ path }) => path).sort(), ["editor/block.json", "tsconfig.json"]);
});

test("all problems of one run are reported on their own lines", async (t) => {
  const root = await makeRepo(t, {
    ...modules,
    "editor/several.ts": [
      "// first",
      "import { readFile } from \"node:fs/promises\";",
      "import { value } from \"../companion/workspace\";",
      "import { value as other } from \"../mcp/tools\";",
      "",
      "/*",
      "  second",
      "*/",
      "export const a = `",
      "  https://example.org",
      "`; // third",
      "export const b = [readFile, value, other];",
      "// fourth",
    ].join("\n"),
    "editor/windows.css": "a { color: red; }\r\n\r\n/* why */\r\n",
    "engine/src/lib.rs": "pub fn a() {}\n\n/// Why.\npub fn b() {}\n",
    "notes/plan.md": "# Plan\n",
  });
  const problems = checkRules(root);
  assert.deepEqual(places(problems.filter(({ path }) => path !== "notes/plan.md")), [
    "editor/several.ts:1",
    "editor/several.ts:11",
    "editor/several.ts:13",
    "editor/several.ts:3",
    "editor/several.ts:4",
    "editor/several.ts:6",
    "editor/windows.css:3",
    "engine/src/lib.rs:3",
  ]);
  assert.equal(problemsIn(problems, "notes/plan.md").length, 1);
});

test("files are checked as they are on disk, added to git or not", async (t) => {
  const root = await makeRepo(t, { "added.ts": "// why\n", "changed.ts": "export const a = 1;\n", "cleaned.ts": "// why\n" });
  execFileSync("git", ["add", "."], { cwd: root });
  await writeFiles(root, {
    "changed.ts": "export const a = 1;\n// why\n",
    "cleaned.ts": "export const a = 1;\n",
    "new.ts": "// why\n",
  });
  assert.deepEqual(places(checkRules(root)), ["added.ts:1", "changed.ts:2", "new.ts:1"]);
});

test("hidden folders and names with spaces or accents are checked", async (t) => {
  const paths = [".github/workflows/ci.yml", "editor/two words.css", "editor/señal.ts"];
  const root = await makeRepo(t, { [paths[0]]: "# why\n", [paths[1]]: "/* why */\n", [paths[2]]: "// why\n" });
  assert.deepEqual(places(checkRules(root)), paths.map((path) => `${path}:1`).sort());
});

test("a file that is deleted but still tracked is passed over", async (t) => {
  const root = await makeRepo(t, { "gone.ts": "// why\n", "docs/gone.md": "# Gone\n", "kept.ts": "export const a = 1;\n" });
  execFileSync("git", ["add", "."], { cwd: root });
  await rm(join(root, "gone.ts"));
  await rm(join(root, "docs"), { recursive: true });
  assert.deepEqual(checkRules(root), []);
  await writeFiles(root, { "kept.ts": "// why\n" });
  assert.deepEqual(places(checkRules(root)), ["kept.ts:1"]);
});

test("a file that git ignores is not checked", async (t) => {
  const files = { "local/plan.md": "# Plan\n", "local/draft.ts": "// why\n", "editor/built.css": "/* why */\n" };
  const root = await makeRepo(t, files);
  assert.deepEqual(new Set(checkRules(root).map(({ path }) => path)), new Set(Object.keys(files)));
  await writeFiles(root, { ".gitignore": "/local/\n/editor/built.css\n" });
  assert.deepEqual(checkRules(root), []);
});

test("a link to a folder does not stop the check", async (t) => {
  const packages = await makeRepo(t, { "package/index.ts": "// why\n" });
  const root = await makeRepo(t, { "kept.ts": "export const a = 1;\n" });
  await symlink(packages, join(root, "node_modules"));
  assert.deepEqual(checkRules(root), []);
  await writeFiles(root, { "kept.ts": "// why\n" });
  assert.deepEqual(places(checkRules(root)), ["kept.ts:1"]);
});

test("this repo follows its own rules", () => {
  const problems = checkRules();
  const first = problems.slice(0, 20).map(({ path, line, message }) => `${path}:${line} ${message}`).join("\n");
  assert.equal(problems.length, 0, `${problems.length} problems, starting with:\n${first}`);
});
