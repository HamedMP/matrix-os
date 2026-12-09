import ts from "typescript";
import { asFunction, findDefinition, returned, type Exported, type RouteFunction } from "./definitions.js";
import { NO_MODULES, type Modules } from "./modules.js";

/** Stands for a value that is only known at run time. */
export const HOLE = "\0";
/** Going over this throws, because dropping a value could hide a route. */
const MAX_ALTERNATIVES = 512;
const MAX_DEPTH = 12;

/** The method of the enclosing class that `this.name` means. */
function methodOf(callee: ts.Expression): RouteFunction | null {
  if (!ts.isPropertyAccessExpression(callee) || callee.expression.kind !== ts.SyntaxKind.ThisKeyword) return null;
  const owner = ts.findAncestor(callee, ts.isClassLike);
  const member = owner?.members.find(({ name }) => name && ts.isIdentifier(name) && name.text === callee.name.text);
  return asFunction(member && ts.isPropertyDeclaration(member) ? member.initializer : member);
}

/** What a name stands for, following an import to the module it names. */
export function valueOf(use: ts.Identifier, modules: Modules): Exported | undefined {
  const definition = findDefinition(use);
  if (definition?.kind === "import") return modules.find(definition.name, definition.from, use.getSourceFile().fileName);
  return definition?.kind === "value" ? definition.value : undefined;
}

export function calledFunction(callee: ts.Expression, modules: Modules): RouteFunction | null {
  return ts.isIdentifier(callee) ? asFunction(valueOf(callee, modules)) : methodOf(callee);
}

const callsByFile = new WeakMap<ts.SourceFile, Map<RouteFunction, ts.CallExpression[]>>();

/** Calls of a function in the file that declares it. */
function callsInFile(target: RouteFunction): readonly ts.CallExpression[] {
  const source = target.getSourceFile();
  let calls = callsByFile.get(source);
  if (!calls) {
    const found = new Map<RouteFunction, ts.CallExpression[]>();
    const visit = (node: ts.Node): void => {
      const called = ts.isCallExpression(node) ? calledFunction(node.expression, NO_MODULES) : null;
      if (called) found.set(called, [...(found.get(called) ?? []), node as ts.CallExpression]);
      ts.forEachChild(node, visit);
    };
    visit(source);
    callsByFile.set(source, calls = found);
  }
  return calls.get(target) ?? [];
}

function distinct(values: string[]): string[] {
  const unique = [...new Set(values)];
  if (unique.length > MAX_ALTERNATIVES) throw new Error(`Too many values for one path, such as ${JSON.stringify(unique[0])}`);
  return unique;
}

/** A query does not change the route, and its parts multiply the values. */
function withoutQuery(text: string): string {
  return /^[^\s?#]*[?#]/.exec(text)?.[0] ?? text;
}

function combine(left: string[], right: string[]): string[] {
  return distinct(left.flatMap((head) => right.map((tail) => withoutQuery(head + tail))));
}

/** True for expressions whose operands are read together with them. */
export function isComposite(node: ts.Node): node is ts.TemplateExpression | ts.BinaryExpression {
  return ts.isTemplateExpression(node)
    || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken);
}

/** What is known while following one path. */
interface Trail {
  depth: number;
  /** Parameter values of the calls being followed. */
  bound: ReadonlyMap<ts.ParameterDeclaration, string[]>;
  /** Functions and parameters being followed, to stop at recursion. */
  active: ReadonlySet<ts.Node>;
}

const START: Trail = { depth: 0, bound: new Map(), active: new Set() };

function argumentValues(call: ts.CallExpression, parameter: ts.ParameterDeclaration, modules: Modules, trail: Trail): string[] {
  const index = parameter.parent.parameters.indexOf(parameter);
  if (call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) return [HOLE];
  const value = call.arguments[index] ?? parameter.initializer;
  return value ? evaluate(value, modules, trail) : [""];
}

function evaluateCall(call: ts.CallExpression, modules: Modules, trail: Trail): string[] {
  const target = calledFunction(call.expression, modules);
  if (!target || trail.active.has(target)) return [HOLE];
  const results = returned(target);
  if (results.length === 0) return [HOLE];
  const bound = new Map(trail.bound);
  for (const parameter of target.parameters) bound.set(parameter, argumentValues(call, parameter, modules, trail));
  const inside: Trail = { depth: trail.depth, bound, active: new Set([...trail.active, target]) };
  return distinct(results.flatMap((result) => evaluate(result, modules, inside)));
}

/** A parameter's value: from the call being followed, or else from every call in the same file. */
function evaluateParameter(parameter: ts.ParameterDeclaration, modules: Modules, trail: Trail): string[] {
  const known = trail.bound.get(parameter);
  if (known) return known;
  const target = asFunction(parameter.parent);
  if (!target || trail.active.has(parameter)) return [HOLE];
  const calls = callsInFile(target);
  const outside: Trail = { ...trail, active: new Set([...trail.active, parameter]) };
  return calls.length > 0 ? distinct(calls.flatMap((call) => argumentValues(call, parameter, modules, outside))) : [HOLE];
}

/** Read a string column in a literal tuple loop, such as the task archive/unarchive registrations. */
function loopStrings(binding: ts.Node): string[] {
  if (!ts.isBindingElement(binding) || !ts.isArrayBindingPattern(binding.parent)
    || binding.dotDotDotToken || binding.initializer) return [HOLE];
  const declaration = binding.parent.parent;
  if (!ts.isVariableDeclaration(declaration) || !ts.isVariableDeclarationList(declaration.parent)
    || !(declaration.parent.flags & ts.NodeFlags.Const)) return [HOLE];
  const loop = declaration.parent.parent;
  if (!ts.isForOfStatement(loop)) return [HOLE];
  const rows = ts.isAsExpression(loop.expression) ? loop.expression.expression : loop.expression;
  if (!ts.isArrayLiteralExpression(rows)) return [HOLE];
  const index = binding.parent.elements.indexOf(binding);
  const values: string[] = [];
  for (const row of rows.elements) {
    if (!ts.isArrayLiteralExpression(row) || row.elements.slice(0, index + 1).some(ts.isSpreadElement)) return [HOLE];
    const value = row.elements[index];
    if (!value || !ts.isStringLiteralLike(value)) return [HOLE];
    values.push(value.text);
  }
  return distinct(values);
}

/** Every string an expression can be, with `HOLE` for the parts this cannot follow. */
export function evaluate(node: ts.Expression, modules: Modules, trail: Trail = START): string[] {
  if (trail.depth > MAX_DEPTH) return [HOLE];
  const deeper: Trail = { ...trail, depth: trail.depth + 1 };
  const next = (child: ts.Expression) => evaluate(child, modules, deeper);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.reduce((text, span) => combine(combine(text, next(span.expression)), [span.literal.text]), [node.head.text]);
  }
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return combine(next(node.left), next(node.right));
    const either = [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken];
    return either.includes(node.operatorToken.kind) ? distinct([...next(node.left), ...next(node.right)]) : [HOLE];
  }
  if (ts.isConditionalExpression(node)) return distinct([...next(node.whenTrue), ...next(node.whenFalse)]);
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
    return next(node.expression);
  }
  if (ts.isCallExpression(node)) return evaluateCall(node, modules, deeper);
  if (!ts.isIdentifier(node)) return [HOLE];
  const definition = findDefinition(node);
  if (definition?.kind === "binding") return loopStrings(definition.binding);
  if (definition?.kind === "parameter") return evaluateParameter(definition.parameter, modules, deeper);
  const value = valueOf(node, modules);
  return value && !ts.isFunctionDeclaration(value) ? next(value) : [HOLE];
}
