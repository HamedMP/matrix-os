import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { isAppOsOperationName } from "@matrix-os/contracts/app-os";
import type { RouteClassification } from "./classification.js";
import { HOLE, addExports, evaluate, isComposite, type Exports } from "./evaluate.js";

/**
 * Collects the gateway routes that first-party clients name in source.
 *
 * It reads strings, templates and `+` joins. It follows constants, path
 * functions, and arguments passed to functions in the same file. It misses a
 * path that is changed by a string method, or whose parts arrive from another
 * file, in an object or through component props. A route that exists only in
 * such a form is not checked. `non-gateway.ts` lists paths other servers own.
 */
const CLIENT_TREES = ["shell/src", "desktop/src", "apps/mobile", "packages/ui/src"];
/** Read for path constants, and for routes in its client modules, which run inside the trees above. */
export const CONTRACTS = "packages/contracts/src";
const CONTRACT_CLIENT = /(?:^|[/-])client\.ts$/;
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", "build", "out", "ios", "android", "coverage", "tests", "test", "e2e"]);
const SOURCE_FILE = /\.[cm]?tsx?$/;
const SKIPPED_FILE = /\.(?:test|spec|stories)\.[cm]?tsx?$|\.d\.[cm]?ts$/;

export async function listSources(root: string, directory: string): Promise<string[]> {
  let entries;
  try { entries = await readdir(join(root, directory), { withFileTypes: true }); }
  catch (error: unknown) {
    // A fixture holds only some trees. The repository test checks that each tree yields routes.
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORIES.has(entry.name) || /^(?:\.|__)/.test(entry.name) ? [] : listSources(root, path);
    }
    return entry.isFile() && SOURCE_FILE.test(entry.name) && !SKIPPED_FILE.test(entry.name) ? [path] : [];
  }));
  return nested.flat();
}

export async function parse(root: string, path: string): Promise<ts.SourceFile> {
  return ts.createSourceFile(path, await readFile(join(root, path), "utf8"), ts.ScriptTarget.Latest, true);
}

/** What may come before the path: nothing, a run-time origin, or a Matrix origin. */
const ORIGIN = new RegExp(`^(?:|${HOLE}+|(?:https?|wss?)://(?:${HOLE}|localhost|127\\.0\\.0\\.1|(?:app|api)\\.matrix-os\\.com)[^/]*)(?:/vm/${HOLE})?$`);

/** The normalized gateway route in one evaluated string, or null. */
export function gatewayRoute(text: string): string | null {
  const match = /\/(?:api|ws|files|icons|system-icons|modules|apps|health|metrics)(?=[/?#]|$)/.exec(text);
  if (!match || !ORIGIN.test(text.slice(0, match.index))) return null;
  const path = text.slice(match.index).split(/[?#]/)[0]!;
  if (/^\/(?:health|metrics)(?:\/|$)/.test(path)) return path.lastIndexOf("/") === 0 ? path : null;
  const tree = /^\/(files|icons|system-icons|modules|apps)(?:\/|$)/.exec(path)?.[1];
  if (tree) return path.length > tree.length + 2 && !path.includes("*") ? `/${tree}/:p` : null;
  // A closing slash marks a prefix to compare with, not a request.
  if (path === "/api" || path.endsWith("/")) return null;
  const segments: string[] = [];
  for (const segment of path.slice(1).split("/")) {
    const literal = segment.split(HOLE)[0]!;
    if (segment.startsWith(HOLE) || segment.startsWith(":")) {
      if (segment.endsWith("*")) return null;
      segments.push(":p");
      continue;
    }
    if (!/^[A-Za-z0-9._~%-]+$/.test(literal)) return null;
    segments.push(literal);
    // A value glued to a word is a query string.
    if (literal !== segment) break;
  }
  return `/${segments.join("/")}`;
}

const COMPARISONS = new Set(["startsWith", "endsWith", "includes"]);
function isComparison(node: ts.Node): boolean {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && COMPARISONS.has(node.expression.name.text);
}

/** `new URL(path, base)` where every base is a host that is not Matrix. */
function joinsOtherHost(node: ts.Node, exports: Exports): boolean {
  if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== "URL") return false;
  const base = node.arguments?.[1];
  return base !== undefined && evaluate(base, exports).every((text) => {
    const origin = /^(?:https?|wss?):\/\/[^/]+/.exec(text)?.[0];
    return origin !== undefined && !ORIGIN.test(origin);
  });
}

/** Quoted paths inside a page script that is itself a string. */
const EMBEDDED_PATH = /["'](\/(?:api|ws)\/[^"'\s]*)["']/g;

/** String constants a file imports: importing a path counts as using it. */
function importedText(node: ts.ImportDeclaration, exports: Exports): string[] {
  const bindings = node.importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings) || node.importClause?.isTypeOnly) return [];
  return bindings.elements.flatMap((element) => {
    const value = exports.get((element.propertyName ?? element.name).text);
    return value && !ts.isFunctionDeclaration(value) ? evaluate(value, exports) : [];
  });
}

function routesIn(source: ts.SourceFile, exports: Exports): Set<string> {
  const routes = new Set<string>();
  const add = (texts: string[]): void => {
    for (const text of texts) {
      for (const candidate of [text, ...[...text.matchAll(EMBEDDED_PATH)].map((match) => match[1]!)]) {
        const route = gatewayRoute(candidate);
        if (route) routes.add(route);
      }
    }
  };
  const visit = (node: ts.Node, joined: boolean): void => {
    if (ts.isImportDeclaration(node)) add(importedText(node, exports));
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || isComparison(node) || joinsOtherHost(node, exports)) return;
    const composite = isComposite(node);
    if (!joined && (composite || ts.isStringLiteralLike(node) || ts.isCallExpression(node))) add(evaluate(node, exports));
    const transparent = composite || (joined && (ts.isTemplateSpan(node) || ts.isParenthesizedExpression(node) || ts.isConditionalExpression(node)));
    ts.forEachChild(node, (child) => { visit(child, transparent); });
  };
  visit(source, false);
  return routes;
}

/** Each route with the files that name it, both sorted. */
export async function collectClientRouteFiles(root: string): Promise<Map<string, string[]>> {
  const paths = (await Promise.all([...CLIENT_TREES, CONTRACTS].map((tree) => listSources(root, tree)))).flat().sort();
  const sources = await Promise.all(paths.map((path) => parse(root, path)));
  const exports: Exports = new Map();
  for (const source of sources) addExports(source, exports);
  const clients = sources.filter(({ fileName }) => !fileName.startsWith(`${CONTRACTS}/`) || CONTRACT_CLIENT.test(fileName));
  const found = new Map<string, string[]>();
  for (const source of clients) {
    for (const route of routesIn(source, exports)) found.set(route, [...(found.get(route) ?? []), source.fileName]);
  }
  return new Map([...found].sort(([left], [right]) => (left < right ? -1 : 1)));
}

export async function collectClientRoutes(root: string): Promise<string[]> {
  return [...(await collectClientRouteFiles(root)).keys()];
}

export function findCoverageProblems(
  routes: ReadonlyMap<string, readonly string[]>,
  classification: Readonly<Record<string, RouteClassification>>,
): string[] {
  if (routes.size === 0) return ["No client routes were collected"];
  const problems: string[] = [];
  for (const [route, files] of routes) {
    if (!Object.hasOwn(classification, route)) problems.push(`Unclassified route ${route} in ${files.join(", ")}`);
  }
  for (const [route, entry] of Object.entries(classification)) {
    if ("exposed" in entry && !isAppOsOperationName(entry.exposed)) problems.push(`Unknown operation ${String(entry.exposed)} for ${route}`);
    if ("notForApps" in entry && entry.notForApps.trim() === "") problems.push(`Missing reason for ${route}`);
    if (!routes.has(route)) problems.push(`Stale classification ${route}`);
  }
  return problems;
}
