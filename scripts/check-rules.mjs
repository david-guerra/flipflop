import { readFileSync } from "node:fs";
import { extname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { repoFiles } from "./repo-files.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url));
const documents = ["README.md", "AGENTS.md", "CLAUDE.md", "GLOSSARY.md", "DECISIONS.md"];
const mayImport = {
  engine: [],
  format: ["engine"],
  editor: ["engine", "format", "companion/protocol"],
  companion: ["engine", "format"],
  mcp: ["engine", "format", "companion", "editor/shapes", "storage"],
  storage: ["engine"],
  desktop: ["storage", "mcp"],
};
const folders = [...Object.keys(mayImport), "scripts", "site", "tests"];
const foldersWithPages = ["editor", "mcp", "site"];
const filesWithoutRules = ["LICENSE", ".gitignore", "Cargo.lock", "desktop/icons/icon.icns", "desktop/icons/icon.png"];
const testThatRuns = /\.test\.ts$|^tests\/((app|browser)\/)?[^/]+\.test\.mjs$/;
const pathInMarkup = /(?<=["'(=\s])(?:\.{0,2}|@)\/[^\s"'()<>]+/g;

const textOrComment = {
  ".css": /"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|url\([^"')]*\)|(?<comment>\/\*[^]*?\*\/)/g,
  ".rs": /\br(#*)"[^]*?"\1|"(?:\\[^]|[^"\\])*"|'(?:\\(?:u\{[^}]*\}|x..|.)|[^\\'])'|(?<comment>\/\/.*|\/\*(?:\/\*[^]*?\*\/|(?!\*\/)[^])*\*\/)/g,
  ".toml": /"""[^]*?"""|'''[^]*?'''|"(?:\\.|[^"\\])*"|'[^']*'|(?<comment>#.*)/g,
  ".yml": /^([ \t]*).*[|>][-+\d]*[ \t]*\n(?:\1[ \t]+.*\n?|[ \t]*\n)*|(?<=^|[\s,[{])(?:"(?:\\[^]|[^"\\])*"|'(?:''|[^'])*')|(?<=^|\s)(?<comment>#.*)/gm,
};

function commentsByPattern(text, pattern) {
  return [...text.matchAll(pattern)].filter(({ groups }) => groups.comment).map(({ index }) => index);
}

function parse(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const comments = new Set();
  const strings = [];
  function visit(node) {
    if (ts.isJsxText(node)) return;
    const children = node.getChildren();
    if (children.length === 0) {
      for (const { pos } of ts.getLeadingCommentRanges(text, node.pos) ?? []) comments.add(pos);
      for (const { pos } of ts.getTrailingCommentRanges(text, node.pos) ?? []) comments.add(pos);
    }
    if (ts.isStringLiteralLike(node)) strings.push({ at: node.getStart(), target: node.text });
    children.forEach(visit);
  }
  visit(source);
  return { comments: [...comments], strings };
}

function commentsInMarkup(text) {
  const inside = [...text.matchAll(/(<(script|style)\b[^>]*>)([^]*?)<\/\2>/g)].flatMap(({ index, 1: tag, 2: kind, 3: body }) =>
    (kind === "script" ? parse("script.mjs", body).comments : commentsByPattern(body, textOrComment[".css"]))
      .map((at) => index + tag.length + at));
  return [...[...text.matchAll(/<!--/g)].map(({ index }) => index), ...inside];
}

function forbiddenImport(path, target) {
  const part = path.split("/")[0];
  if (!Object.hasOwn(mayImport, part) || !/^(\.|@?\/)/.test(target)) return;
  const file = target.replace(/\?.*$/, "").replace(/\.\w+$/, "");
  const from = file.startsWith("@/") ? "editor" : file.startsWith("/") ? "." : posix.dirname(path);
  const module = posix.join(from, file.replace(/^@?\//, ""));
  if (!folders.includes(module.split("/")[0])) return;
  if (![part, ...mayImport[part]].some((allowed) => module === allowed || module.startsWith(`${allowed}/`))) return module;
}

function forbiddenImports(path, targets) {
  return targets.flatMap(({ at, target }) => {
    const module = forbiddenImport(path, target);
    return module ? [{ at, message: `${path.split("/")[0]} may not import ${module}` }] : [];
  });
}

function pathsInMarkup(text) {
  return [...text.matchAll(pathInMarkup)].map(({ index, 0: target }) => ({ at: index, target }));
}

function pathsInCargo(text) {
  return [...text.matchAll(/(?<=\bpath\s*=\s*["'])[^"']+/g)].map(({ index, 0: target }) => ({ at: index, target }));
}

function isPlainJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function problemsInText(path, kind, text) {
  const comment = (at) => ({ at, message: "comment: use a clearer name, a test, or an entry in DECISIONS.md" });
  if ([".ts", ".tsx", ".mjs"].includes(kind)) {
    const { comments, strings } = parse(path, text);
    return [...comments.map(comment), ...forbiddenImports(path, strings)];
  }
  if ([".html", ".svg"].includes(kind)) return [...commentsInMarkup(text).map(comment), ...forbiddenImports(path, pathsInMarkup(text))];
  if (kind === ".css") return [...commentsByPattern(text, textOrComment[kind]).map(comment), ...forbiddenImports(path, pathsInMarkup(text))];
  if (kind === ".json") return isPlainJson(text) ? [] : [{ at: 0, message: "not plain JSON, which has no comments" }];
  if (kind === ".toml") return [...commentsByPattern(text, textOrComment[kind]).map(comment), ...forbiddenImports(path, pathsInCargo(text))];
  if (Object.hasOwn(textOrComment, kind)) return commentsByPattern(text, textOrComment[kind]).map(comment);
  return [{ at: 0, message: "unknown kind of file: teach scripts/check-rules.mjs to read it, or keep it in local/" }];
}

function problemWithPlace(path, kind) {
  if (kind === ".md" && !documents.includes(path)) return `only ${documents.join(", ")} may be Markdown`;
  if (kind === ".html" && !foldersWithPages.includes(path.split("/")[0])) return `pages belong in ${foldersWithPages.join(", ")}; notes go in local/`;
  if (/\.(test|spec)\.\w+$/.test(path) && !testThatRuns.test(path)) return "no command runs this test: name it *.test.ts, or put it in tests/, tests/app/ or tests/browser/ as *.test.mjs";
}

function problemsIn(path) {
  const kind = extname(path);
  const misplaced = problemWithPlace(path, kind);
  const found = misplaced ? [{ at: 0, message: misplaced }] : [];
  if (kind === ".md" || filesWithoutRules.includes(path)) return found.map(({ message }) => ({ line: 1, message }));
  const text = readFileSync(join(root, path), "utf8");
  return [...found, ...problemsInText(path, kind, text)].map(({ at, message }) => ({ line: text.slice(0, at).split("\n").length, message }));
}

for (const path of repoFiles(root)) {
  for (const { line, message } of problemsIn(path)) {
    console.log(`${path}:${line} ${message}`);
    process.exitCode = 1;
  }
}
