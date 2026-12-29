import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { parseSync, Visitor, type ESTree } from "vite";

const clientPackages =
  /^(?:preact(?:\/(?:hooks|jsx-runtime|jsx-dev-runtime))?|@preact\/signals|preact-iso)$/u;
const root = process.cwd();
const sharedRoot = resolve(root, "src/shared");
const clientRoot = resolve(root, "client");

function isInside(directory: string, path: string): boolean {
  const rest = relative(directory, path);
  return rest !== "" && rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

const paths = readFileSync(0, "utf8").split("\n").filter(Boolean);
for (const path of paths) {
  const shared = path.startsWith("src/shared/");
  const rule = shared ? "shared-purity" : "client-imports";
  const source = readFileSync(path, "utf8");
  const reject = (reason: string): void => {
    process.stderr.write(`architecture violation: [${rule}] ${path}: ${reason}\n`);
    process.exitCode = 1;
  };

  const allowed = (target: string) =>
    isInside(sharedRoot, target) || (!shared && isInside(clientRoot, target));

  const check = (specifier: ESTree.Expression): void => {
    const value = specifier.type === "Literal" ? specifier.value : null;
    if (typeof value !== "string") {
      reject("imports must use literal module specifiers");
      return;
    }
    if (!shared && clientPackages.test(value)) return;
    if (!/^\.\.?\//u.test(value) || /[?#\\]/u.test(value)) {
      reject(`import outside the allowed browser boundary: ${value}`);
      return;
    }
    const target = resolve(dirname(path), value);
    // Resolve an existing file or its nearest existing parent, including symlinks.
    const resolveExisting = (file: string): string => {
      try {
        return realpathSync(file);
      } catch {
        return resolve(resolveExisting(dirname(file)), basename(file));
      }
    };
    const resolved = resolveExisting(target);
    if (!allowed(target) || !allowed(resolved))
      reject(`import outside the allowed browser boundary: ${value}`);
  };

  if (!allowed(realpathSync(path))) reject("source resolves outside the allowed browser boundary");
  if (/^\s*\/\/\/\s*<reference\b/mu.test(source)) reject("reference directives are forbidden");
  const parsed = parseSync(path, source);
  for (const error of parsed.errors) reject(error.message);
  new Visitor({
    ImportDeclaration: ({ source }) => check(source),
    ExportAllDeclaration: ({ source }) => check(source),
    ExportNamedDeclaration: ({ source }) => {
      if (source) check(source);
    },
    ImportExpression: ({ source }) => check(source),
    TSImportType: ({ source }) => check(source),
    TSImportEqualsDeclaration: () => reject("use ECMAScript imports"),
    CallExpression: ({ callee }) => {
      if (callee.type === "Identifier" && callee.name === "require")
        reject("use ECMAScript imports");
      if (callee.type === "MemberExpression" && callee.object.type === "MetaProperty")
        reject("imports generated via import.meta are forbidden");
    },
  }).visit(parsed.program);
}
