import ts from "typescript";

/** Stands for a value that is only known at run time. */
export const HOLE = "\0";
/** Going over this throws, because dropping a value could hide a route. */
const MAX_ALTERNATIVES = 512;
const MAX_DEPTH = 12;

/** Exported string constants and path functions by name. `null` marks a name exported twice. */
export type Exports = Map<string, ts.Expression | ts.FunctionDeclaration | null>;

type PathFunction = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration;
type Definition = ts.Expression | ts.FunctionDeclaration | ts.ParameterDeclaration | { imported: string } | "unknown";

/** Where a name is declared, searching outwards from its use. */
function findDefinition(use: ts.Identifier): Definition {
  for (let scope: ts.Node | undefined = use.parent; scope; scope = scope.parent) {
    const parameter = ts.isFunctionLike(scope) ? scope.parameters.find(({ name }) => bindsName(name, use.text)) : undefined;
    if (parameter) return ts.isParameter(parameter) && ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken ? parameter : "unknown";
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isModuleBlock(scope) && !ts.isCaseClause(scope)) continue;
    for (const statement of scope.statements) {
      const found = definitionIn(statement, use.text);
      if (found) return found;
    }
  }
  return "unknown";
}

function bindsName(name: ts.BindingName, text: string): boolean {
  if (ts.isIdentifier(name)) return name.text === text;
  return name.elements.some((element) => ts.isBindingElement(element) && bindsName(element.name, text));
}

function definitionIn(statement: ts.Statement, text: string): Definition | null {
  if (ts.isVariableStatement(statement)) {
    for (const declaration of statement.declarationList.declarations) {
      if (!bindsName(declaration.name, text)) continue;
      return ts.isIdentifier(declaration.name) && declaration.initializer ? declaration.initializer : "unknown";
    }
  }
  if (ts.isFunctionDeclaration(statement) && statement.name?.text === text) return statement;
  if (ts.isImportDeclaration(statement)) {
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      const specifier = bindings.elements.find((element) => element.name.text === text);
      if (specifier) return { imported: (specifier.propertyName ?? specifier.name).text };
    }
  }
  return null;
}

/** The function an expression is, also inside `useCallback`. */
function asFunction(node: ts.Node | undefined): PathFunction | null {
  if (!node) return null;
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useCallback") return asFunction(node.arguments[0]);
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node) ? node : null;
}

/** The method of the enclosing class that `this.name` means. */
function methodOf(callee: ts.Expression): PathFunction | null {
  if (!ts.isPropertyAccessExpression(callee) || callee.expression.kind !== ts.SyntaxKind.ThisKeyword) return null;
  const owner = ts.findAncestor(callee, ts.isClassLike);
  const member = owner?.members.find(({ name }) => name && ts.isIdentifier(name) && name.text === callee.name.text);
  return asFunction(member && ts.isPropertyDeclaration(member) ? member.initializer : member);
}

function calledFunction(callee: ts.Expression, exports: Exports): PathFunction | null {
  if (!ts.isIdentifier(callee)) return methodOf(callee);
  const definition = findDefinition(callee);
  if (definition === "unknown") return null;
  return asFunction("imported" in definition ? exports.get(definition.imported) ?? undefined : definition);
}

const callsByFile = new WeakMap<ts.SourceFile, Map<PathFunction, ts.CallExpression[]>>();

/** Calls of a function in the file that declares it. */
function callsInFile(target: PathFunction): readonly ts.CallExpression[] {
  const source = target.getSourceFile();
  let calls = callsByFile.get(source);
  if (!calls) {
    const found = new Map<PathFunction, ts.CallExpression[]>();
    const visit = (node: ts.Node): void => {
      const called = ts.isCallExpression(node) ? calledFunction(node.expression, new Map()) : null;
      if (called) found.set(called, [...(found.get(called) ?? []), node as ts.CallExpression]);
      ts.forEachChild(node, visit);
    };
    visit(source);
    callsByFile.set(source, calls = found);
  }
  return calls.get(target) ?? [];
}

function returned(node: PathFunction): ts.Expression[] {
  if (!node.body) return [];
  if (!ts.isBlock(node.body)) return [node.body];
  const found: ts.Expression[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isFunctionLike(child)) return;
    if (ts.isReturnStatement(child) && child.expression) found.push(child.expression);
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node.body, visit);
  return found;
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

function argumentValues(call: ts.CallExpression, parameter: ts.ParameterDeclaration, exports: Exports, trail: Trail): string[] {
  const index = parameter.parent.parameters.indexOf(parameter);
  if (call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) return [HOLE];
  const value = call.arguments[index] ?? parameter.initializer;
  return value ? evaluate(value, exports, trail) : [""];
}

function evaluateCall(call: ts.CallExpression, exports: Exports, trail: Trail): string[] {
  const target = calledFunction(call.expression, exports);
  if (!target || trail.active.has(target)) return [HOLE];
  const results = returned(target);
  if (results.length === 0) return [HOLE];
  const bound = new Map(trail.bound);
  for (const parameter of target.parameters) bound.set(parameter, argumentValues(call, parameter, exports, trail));
  const inside: Trail = { depth: trail.depth, bound, active: new Set([...trail.active, target]) };
  return distinct(results.flatMap((result) => evaluate(result, exports, inside)));
}

/** A parameter's value: from the call being followed, or else from every call in the same file. */
function evaluateParameter(parameter: ts.ParameterDeclaration, exports: Exports, trail: Trail): string[] {
  const known = trail.bound.get(parameter);
  if (known) return known;
  const target = asFunction(parameter.parent);
  if (!target || trail.active.has(parameter)) return [HOLE];
  const calls = callsInFile(target);
  const outside: Trail = { ...trail, active: new Set([...trail.active, parameter]) };
  return calls.length > 0 ? distinct(calls.flatMap((call) => argumentValues(call, parameter, exports, outside))) : [HOLE];
}

/** Every string an expression can be, with `HOLE` for the parts this cannot follow. */
export function evaluate(node: ts.Expression, exports: Exports, trail: Trail = START): string[] {
  if (trail.depth > MAX_DEPTH) return [HOLE];
  const deeper: Trail = { ...trail, depth: trail.depth + 1 };
  const next = (child: ts.Expression) => evaluate(child, exports, deeper);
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
  if (ts.isCallExpression(node)) return evaluateCall(node, exports, deeper);
  if (!ts.isIdentifier(node)) return [HOLE];
  let definition: Definition | null | undefined = findDefinition(node);
  if (definition !== "unknown" && "imported" in definition) definition = exports.get(definition.imported);
  if (!definition || definition === "unknown" || "imported" in definition || ts.isFunctionDeclaration(definition)) return [HOLE];
  return ts.isParameter(definition) ? evaluateParameter(definition, exports, deeper) : next(definition);
}

/** Adds one file's exported constants and functions. */
export function addExports(source: ts.SourceFile, exports: Exports): void {
  const add = (name: string, value: ts.Expression | ts.FunctionDeclaration) => exports.set(name, exports.has(name) ? null : value);
  for (const statement of source.statements) {
    if (!ts.canHaveModifiers(statement) || !ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isFunctionDeclaration(statement) && statement.name) add(statement.name.text, statement);
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (ts.isIdentifier(name) && initializer) add(name.text, initializer);
    }
  }
}
