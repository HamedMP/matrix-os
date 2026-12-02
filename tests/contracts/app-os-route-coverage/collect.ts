import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { isAppOsOperationName } from "@matrix-os/contracts/app-os";
import type { RouteClassification } from "./classification.js";
import { HOLE, evaluate, isComposite, valueOf } from "./evaluate.js";
import { loadModules, type Modules } from "./modules.js";

/**
 * Collects the gateway routes that first-party clients name in source.
 *
 * It reads strings, templates and `+` joins. It follows constants, path
 * functions, and arguments passed to functions in the same file. It misses a
 * path that is changed by a string method, or whose parts arrive from another
 * file, in an object or through component props. Those routes are listed by
 * hand in `recorded.ts`. `non-gateway.ts` lists paths other servers own.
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

/** Where a Matrix address starts: a run-time value, or a host that serves Matrix. */
const ORIGIN = `(?:${HOLE}+|(?:https?|wss?)://(?:${HOLE}|localhost|127\\.0\\.0\\.1|(?:app|api)\\.matrix-os\\.com)[^/]*)`;
const MATRIX_ORIGIN = new RegExp(`^${ORIGIN}$`);
/** An address with its computer and runtime slot prefixes, as `shell/src/lib/gateway.ts` builds them, and then the path. */
const ADDRESS = new RegExp(`^${ORIGIN}?(?:/vm/[^/]+)?(?:/~runtime/[^/]+)?(/(?:api|ws|files|icons|system-icons|modules|apps|health|metrics)(?:[/?#].*)?)$`, "s");

/** The normalized gateway route in one evaluated string, or null. A closing slash marks a prefix, unless the string is requested. */
export function gatewayRoute(text: string, requested = false): string | null {
  let path = ADDRESS.exec(text)?.[1]?.split(/[?#]/)[0];
  if (path === undefined) return null;
  if (/^\/(?:health|metrics)(?:\/|$)/.test(path)) return path.lastIndexOf("/") === 0 ? path : null;
  const lab = /^\/apps\/browser-lab\/(api|viewer)\/(.*)$/.exec(path);
  // Browser Lab has gateway endpoints of its own. Any other viewer path is a file of the viewer page.
  if (lab?.[1] === "viewer") return lab[2] === "websockify" ? path : "/apps/browser-lab/viewer/:p";
  const tree = lab ? undefined : /^\/(files|icons|system-icons|modules|apps)(?:\/|$)/.exec(path)?.[1];
  if (tree) return path.length > tree.length + 2 && !path.includes("*") ? `/${tree}/:p` : null;
  if (requested) path = path.replace(/\/$/, "");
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

const TEXT_METHODS = new Set([...COMPARISONS, "indexOf", "lastIndexOf", "replace", "replaceAll", "split"]);
/** Whether a string is handed to a call or a constructor, directly or in an object, that does more than read or compare text. */
function isRequested(node: ts.Node): boolean {
  let child = node;
  while (ts.isParenthesizedExpression(child.parent) || ts.isConditionalExpression(child.parent) || ts.isAsExpression(child.parent)
    || (ts.isPropertyAssignment(child.parent) && child.parent.initializer === child) || ts.isObjectLiteralExpression(child.parent)) child = child.parent;
  const user = child.parent;
  if ((!ts.isCallExpression(user) && !ts.isNewExpression(user)) || user.expression === child) return false;
  return !ts.isPropertyAccessExpression(user.expression) || !TEXT_METHODS.has(user.expression.name.text);
}

/** `new URL(path, base)` where every base is a host that is not Matrix. */
function joinsOtherHost(node: ts.Node, modules: Modules): boolean {
  if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== "URL") return false;
  const base = node.arguments?.[1];
  return base !== undefined && evaluate(base, modules).every((text) => {
    const origin = /^(?:https?|wss?):\/\/[^/]+/.exec(text)?.[0];
    return origin !== undefined && !MATRIX_ORIGIN.test(origin);
  });
}

/** Quoted paths inside a page script that is itself a string. */
const EMBEDDED_PATH = /["'](\/(?:api|ws)\/[^"'\s]*)["']/g;

/** String constants a file imports: importing a path counts as using it. */
function importedText(node: ts.ImportDeclaration, modules: Modules): string[] {
  const bindings = node.importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings) || node.importClause?.isTypeOnly) return [];
  return bindings.elements.flatMap(({ name }) => {
    const value = valueOf(name, modules);
    return value && !ts.isFunctionDeclaration(value) ? evaluate(value, modules) : [];
  });
}

function routesIn(source: ts.SourceFile, modules: Modules): Set<string> {
  const routes = new Set<string>();
  const add = (texts: string[], requested = false): void => {
    for (const text of texts) {
      for (const route of [gatewayRoute(text, requested), ...[...text.matchAll(EMBEDDED_PATH)].map((match) => gatewayRoute(match[1]!))]) {
        if (route) routes.add(route);
      }
    }
  };
  const visit = (node: ts.Node, joined: boolean): void => {
    if (ts.isImportDeclaration(node)) add(importedText(node, modules));
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || isComparison(node) || joinsOtherHost(node, modules)) return;
    const composite = isComposite(node);
    if (!joined && (composite || ts.isStringLiteralLike(node) || ts.isCallExpression(node))) add(evaluate(node, modules), isRequested(node));
    // A name is read where it is declared. Only its use shows that a closing slash is requested.
    if (!joined && ts.isIdentifier(node) && isRequested(node)) add(evaluate(node, modules).filter((text) => /\/(?:[?#]|$)/.test(text)), true);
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
  const modules = await loadModules(root, sources);
  const clients = sources.filter(({ fileName }) => !fileName.startsWith(`${CONTRACTS}/`) || CONTRACT_CLIENT.test(fileName));
  const found = new Map<string, string[]>();
  for (const source of clients) {
    for (const route of routesIn(source, modules)) found.set(route, [...(found.get(route) ?? []), source.fileName]);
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
    if ("exposed" in entry && route.startsWith("ANY ")) problems.push(`Name the exact method that ${entry.exposed} uses for ${route.slice(4)}`);
    if ("notForApps" in entry && entry.notForApps.trim() === "") problems.push(`Missing reason for ${route}`);
    if (!routes.has(route)) problems.push(`Stale classification ${route}`);
  }
  return problems;
}
