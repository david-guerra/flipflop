import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { extname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url));
const documents = ["README.md", "AGENTS.md", "CLAUDE.md", "GLOSSARY.md", "DECISIONS.md"];
const mayImport = {
  engine: [],
  format: ["engine"],
  editor: ["engine", "format", "companion/protocol"],
  companion: ["engine", "format"],
  mcp: ["engine", "format", "companion", "editor/shapes"],
};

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
  const imports = [];
  function visit(node) {
    if (ts.isJsxText(node)) return;
    const children = node.getChildren();
    if (children.length === 0) {
      for (const { pos } of ts.getLeadingCommentRanges(text, node.pos) ?? []) comments.add(pos);
      for (const { pos } of ts.getTrailingCommentRanges(text, node.pos) ?? []) comments.add(pos);
    }
    const target = node.moduleSpecifier
      ?? (ts.isImportTypeNode(node) ? node.argument.literal : undefined)
      ?? (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined);
    if (target && ts.isStringLiteralLike(target)) imports.push({ at: target.getStart(), target: target.text });
    children.forEach(visit);
  }
  visit(source);
  return { comments: [...comments], imports };
}

function commentsInMarkup(text) {
  const inside = [...text.matchAll(/(<(script|style)\b[^>]*>)([^]*?)<\/\2>/g)].flatMap(({ index, 1: tag, 2: kind, 3: body }) =>
    (kind === "script" ? parse("script.mjs", body).comments : commentsByPattern(body, textOrComment[".css"]))
      .map((at) => index + tag.length + at));
  return [...[...text.matchAll(/<!--/g)].map(({ index }) => index), ...inside];
}

function forbiddenImport(path, target) {
  const part = path.split("/")[0];
  if (!Object.hasOwn(mayImport, part) || !/^(\.|@\/)/.test(target)) return;
  const file = target.replace(/\?.*$/, "").replace(/\.\w+$/, "");
  const module = file.startsWith("@/") ? posix.join("editor", file.slice(2)) : posix.join(posix.dirname(path), file);
  if (!module.includes("/")) return;
  if (![part, ...mayImport[part]].some((allowed) => module === allowed || module.startsWith(`${allowed}/`))) return module;
}

function problemsIn(path) {
  const kind = extname(path);
  if (kind === ".md") return documents.includes(path) ? [] : [{ line: 1, message: `only ${documents.join(", ")} may be Markdown` }];
  const text = readFileSync(join(root, path), "utf8");
  const comment = (at) => ({ at, message: "comment: use a clearer name, a test, or an entry in DECISIONS.md" });
  const found = [];
  if ([".ts", ".tsx", ".mjs"].includes(kind)) {
    const { comments, imports } = parse(path, text);
    found.push(...comments.map(comment));
    for (const { at, target } of imports) {
      const module = forbiddenImport(path, target);
      if (module) found.push({ at, message: `${path.split("/")[0]} may not import ${module}` });
    }
  } else if ([".html", ".svg"].includes(kind)) {
    found.push(...commentsInMarkup(text).map(comment));
  } else if (Object.hasOwn(textOrComment, kind)) {
    found.push(...commentsByPattern(text, textOrComment[kind]).map(comment));
  }
  return found.map(({ at, message }) => ({ line: text.slice(0, at).split("\n").length, message }));
}

const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
  .split("\0").filter((path) => path && lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile());
for (const path of new Set(files)) {
  for (const { line, message } of problemsIn(path)) {
    console.log(`${path}:${line} ${message}`);
    process.exitCode = 1;
  }
}
