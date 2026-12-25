import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import ts from "typescript";
import { definitionIn, type Exported } from "./definitions.js";

/** Finds what an import names, by module and export name. */
export interface Modules {
  find(name: string, specifier: string, importer: string): Exported | undefined;
}

export const NO_MODULES: Modules = { find: () => undefined };

/** Import aliases, from the tsconfig of each client. */
const ALIASES: ReadonlyArray<{ importer: string; prefix: string; target: string }> = [
  { importer: "shell/", prefix: "@/", target: "shell/src/" },
  { importer: "apps/mobile/", prefix: "@/", target: "apps/mobile/" },
  { importer: "desktop/", prefix: "@renderer/", target: "desktop/src/renderer/src/" },
];
const PACKAGES: Readonly<Record<string, string>> = { "@matrix-os/contracts": "packages/contracts", "@matrix-os/ui": "packages/ui" };

type Manifest = { exports?: Record<string, unknown>; imports?: Record<string, unknown> };
interface Entry { pattern: string; target: string }

/** What the manifests of the shared packages map: `exports` by full specifier, `imports` by package directory and `#name`. */
async function packageEntries(root: string): Promise<Entry[]> {
  const perPackage = await Promise.all(Object.entries(PACKAGES).map(async ([name, directory]) => {
    const manifest = JSON.parse(await readFile(join(root, directory, "package.json"), "utf8")) as Manifest;
    const mapped = [
      ...Object.entries(manifest.exports ?? {}).map(([subpath, target]) => [posix.join(name, subpath), target] as const),
      ...Object.entries(manifest.imports ?? {}).map(([subpath, target]) => [`${directory}/${subpath}`, target] as const),
    ];
    return mapped.flatMap(([pattern, target]) => typeof target === "string" ? [{ pattern, target: posix.join(directory, target) }] : []);
  }));
  // A pattern with `*` gives way to an exact one, and a short pattern to a long one.
  return perPackage.flat().sort((left, right) => Number(left.pattern.includes("*")) - Number(right.pattern.includes("*")) || right.pattern.length - left.pattern.length);
}

function mappedPath(specifier: string, entries: readonly Entry[]): string | undefined {
  for (const { pattern, target } of entries) {
    const [head, tail] = pattern.split("*");
    if (tail === undefined) { if (pattern === specifier) return target; continue; }
    if (specifier.startsWith(head!) && specifier.endsWith(tail)) return target.replace("*", specifier.slice(head!.length, specifier.length - tail.length));
  }
  return undefined;
}

export async function loadModules(root: string, sources: readonly ts.SourceFile[]): Promise<Modules> {
  const byPath = new Map(sources.map((source) => [source.fileName, source]));
  const entries = await packageEntries(root);

  const pathOf = (specifier: string, importer: string): string | undefined => {
    if (specifier.startsWith(".")) return posix.join(posix.dirname(importer), specifier);
    const alias = ALIASES.find(({ importer: tree, prefix }) => importer.startsWith(tree) && specifier.startsWith(prefix));
    if (alias) return alias.target + specifier.slice(alias.prefix.length);
    const inside = specifier.startsWith("#") ? Object.values(PACKAGES).find((directory) => importer.startsWith(`${directory}/`)) : undefined;
    return mappedPath(inside ? `${inside}/${specifier}` : specifier, entries);
  };
  // Bounded by the imports of one run, like `found` below.
  const modules = new Map<string, ts.SourceFile | undefined>();
  const moduleOf = (specifier: string, importer: string): ts.SourceFile | undefined => {
    const key = `${importer}#${specifier}`;
    if (!modules.has(key)) modules.set(key, findModule(specifier, importer));
    return modules.get(key);
  };
  const findModule = (specifier: string, importer: string): ts.SourceFile | undefined => {
    const path = pathOf(specifier, importer);
    if (path === undefined) return undefined;
    const base = path.replace(/\.jsx?$/, "");
    return [path, `${base}.ts`, `${base}.tsx`, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`, `${path}/index.tsx`]
      .map((candidate) => byPath.get(candidate)).find((source) => source !== undefined);
  };

  const exportOf = (source: ts.SourceFile | undefined, name: string, seen: ReadonlySet<string>): Exported | undefined => {
    const key = `${source?.fileName}#${name}`;
    if (!source || seen.has(key)) return undefined;
    const visited = new Set([...seen, key]);
    const local = (text: string): Exported | undefined => {
      for (const statement of source.statements) {
        const found = definitionIn(statement, text);
        if (!found) continue;
        if (found.kind === "import") return exportOf(moduleOf(found.from, source.fileName), found.name, visited);
        return found.kind === "value" ? found.value : undefined;
      }
      return undefined;
    };
    const everything: ts.SourceFile[] = [];
    for (const statement of source.statements) {
      if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        const from = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined;
        if (!statement.exportClause && from !== undefined) {
          const target = moduleOf(from, source.fileName);
          if (target) everything.push(target);
        }
        if (!statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue;
        const specifier = statement.exportClause.elements.find((element) => element.name.text === name);
        if (!specifier) continue;
        const original = (specifier.propertyName ?? specifier.name).text;
        return from === undefined ? local(original) : exportOf(moduleOf(from, source.fileName), original, visited);
      }
      const exported = ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
      if (exported && definitionIn(statement, name)) return local(name);
    }
    for (const target of everything) {
      const found = exportOf(target, name, visited);
      if (found) return found;
    }
    return undefined;
  };

  // The contracts index is long and most imports go through it. Bounded by the imports of one run.
  const found = new Map<string, Exported | undefined>();
  return {
    find: (name, specifier, importer) => {
      const source = moduleOf(specifier, importer);
      if (!source) return undefined;
      const key = `${source.fileName}#${name}`;
      if (!found.has(key)) found.set(key, exportOf(source, name, new Set()));
      return found.get(key);
    },
  };
}
