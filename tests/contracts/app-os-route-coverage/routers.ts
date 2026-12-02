import ts from "typescript";
import { asFunction, findDefinition, returned, type RouteFunction } from "./definitions.js";
import { calledFunction, valueOf } from "./evaluate.js";
import type { Modules } from "./modules.js";

/** Router calls that return the router itself. */
const CHAINED = new Set(["get", "post", "put", "patch", "delete", "options", "all", "on", "use", "route", "onError", "notFound"]);
const EITHER = new Set([ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);

/** Routers are passed in shallow objects. A longer chain is a recursive call that adds a property each time. */
const MAX_PROPERTIES = 4;

/** The `new Hono()` expressions a router expression can be. `resolved` is false when some branch was not followed. */
export interface Routers { created: ReadonlySet<ts.NewExpression>; resolved: boolean }

const NONE: Routers = { created: new Set(), resolved: true };
const UNRESOLVED: Routers = { created: new Set(), resolved: false };

function union(parts: Routers[]): Routers {
  return { created: new Set(parts.flatMap(({ created }) => [...created])), resolved: parts.every(({ resolved }) => resolved) };
}

/**
 * Follows a router to where it is created: through variables, imports,
 * properties, returned values, and arguments at every call of a function.
 * A value that takes any other way is unresolved, never guessed.
 */
export function routerFinder(sources: readonly ts.SourceFile[], modules: Modules): (node: ts.Expression) => Routers {
  /** Calls by name, with a dot before the name of a method. */
  const callsByName = new Map<string, ts.CallExpression[]>();
  const collectCalls = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && (ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression))) {
      const name = ts.isIdentifier(node.expression) ? node.expression.text : `.${node.expression.name.text}`;
      const calls = callsByName.get(name);
      if (calls) calls.push(node);
      else callsByName.set(name, [node]);
    }
    ts.forEachChild(node, collectCalls);
  };
  sources.forEach(collectCalls);

  /** Every call of a named function, or null for a function without a name. A method is matched by name only. */
  const callsOf = (target: RouteFunction): ts.CallExpression[] | null => {
    const name = target.name ?? (ts.isVariableDeclaration(target.parent) ? target.parent.name : undefined);
    if (!name || !ts.isIdentifier(name)) return null;
    if (ts.isMethodDeclaration(target)) return callsByName.get(`.${name.text}`) ?? [];
    return (callsByName.get(name.text) ?? []).filter((call) => calledFunction(call.expression, modules) === target);
  };

  /** `path` names the properties still to take from the value, outermost first. */
  const follow = (node: ts.Expression, path: readonly string[], seen: ReadonlySet<string>): Routers => {
    const key = `${node.getSourceFile().fileName}:${node.pos}:${node.end}:${node.kind}:${path.join(".")}`;
    if (seen.has(key)) return NONE;
    if (path.length > MAX_PROPERTIES) return UNRESOLVED;
    const visited = new Set([...seen, key]);
    const next = (child: ts.Expression, rest = path) => follow(child, rest, visited);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node)) {
      return next(node.expression);
    }
    if (ts.isConditionalExpression(node)) return union([next(node.whenTrue), next(node.whenFalse)]);
    if (ts.isBinaryExpression(node)) return EITHER.has(node.operatorToken.kind) ? union([next(node.left), next(node.right)]) : UNRESOLVED;
    if (node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === "undefined")) return NONE;
    if (ts.isNewExpression(node)) {
      const isRouter = path.length === 0 && ts.isIdentifier(node.expression) && node.expression.text === "Hono";
      return isRouter ? { created: new Set([node]), resolved: true } : UNRESOLVED;
    }
    if (ts.isPropertyAccessExpression(node)) return next(node.expression, [node.name.text, ...path]);
    if (ts.isObjectLiteralExpression(node)) return property(node, path, visited);
    if (ts.isCallExpression(node)) {
      const target = calledFunction(node.expression, modules);
      const results = target ? returned(target) : [];
      if (results.length > 0) return union(results.map((result) => next(result)));
      const chained = path.length === 0 && ts.isPropertyAccessExpression(node.expression) && CHAINED.has(node.expression.name.text);
      return chained ? next((node.expression as ts.PropertyAccessExpression).expression) : UNRESOLVED;
    }
    return ts.isIdentifier(node) ? named(node, path, visited) : UNRESOLVED;
  };

  const property = (node: ts.ObjectLiteralExpression, path: readonly string[], seen: ReadonlySet<string>): Routers => {
    const [name, ...rest] = path;
    if (name === undefined) return UNRESOLVED;
    for (const member of node.properties) {
      if (!member.name || !ts.isIdentifier(member.name) || member.name.text !== name) continue;
      if (ts.isPropertyAssignment(member)) return follow(member.initializer, rest, seen);
      return ts.isShorthandPropertyAssignment(member) ? named(member.name, rest, seen) : UNRESOLVED;
    }
    return union(node.properties.filter(ts.isSpreadAssignment).map(({ expression }) => follow(expression, path, seen)));
  };

  const named = (use: ts.Identifier, path: readonly string[], seen: ReadonlySet<string>): Routers => {
    const definition = findDefinition(use);
    if (definition?.kind === "parameter") return argument(definition.parameter, path, seen);
    if (definition?.kind === "binding") return binding(definition.binding, path, seen);
    const value = valueOf(use, modules);
    return value && !ts.isFunctionDeclaration(value) ? follow(value, path, seen) : UNRESOLVED;
  };

  const binding = (node: ts.Node, path: readonly string[], seen: ReadonlySet<string>): Routers => {
    if (!ts.isBindingElement(node)) return ts.isParameter(node) && !node.dotDotDotToken ? argument(node, path, seen) : UNRESOLVED;
    const name = node.propertyName ?? node.name;
    if (node.dotDotDotToken || !ts.isObjectBindingPattern(node.parent) || !ts.isIdentifier(name)) return UNRESOLVED;
    const owner = node.parent.parent;
    const full = [name.text, ...path];
    return ts.isVariableDeclaration(owner) && owner.initializer ? follow(owner.initializer, full, seen) : binding(owner, full, seen);
  };

  /** A parameter is whatever its function is called with. A function nobody calls gets no router. */
  const argument = (parameter: ts.ParameterDeclaration, path: readonly string[], seen: ReadonlySet<string>): Routers => {
    const target = asFunction(parameter.parent);
    // Calls of a method are found by its name alone, so its type must say that it takes a router.
    const followed = target && (!ts.isMethodDeclaration(target) || /\bHono\b/.test(parameter.type?.getText() ?? ""));
    const calls = followed ? callsOf(target) : null;
    const index = parameter.parent.parameters.indexOf(parameter);
    if (!calls) return UNRESOLVED;
    const routers = union(calls.map((call) => {
      const value = call.arguments[index] ?? parameter.initializer;
      if (call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) return UNRESOLVED;
      return value ? follow(value, path, seen) : NONE;
    }));
    // Other methods of the same name take other things.
    return ts.isMethodDeclaration(parameter.parent) && routers.created.size > 0 ? { ...routers, resolved: true } : routers;
  };

  return (node) => follow(node, [], new Set());
}
