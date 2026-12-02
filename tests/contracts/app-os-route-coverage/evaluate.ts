import ts from "typescript";

/** Stands for a value that is only known at run time. */
export const HOLE = "\0";
const MAX_ALTERNATIVES = 32;
const MAX_DEPTH = 12;

/** Exported string constants and path functions by name. `null` marks a name exported twice. */
export type Exports = Map<string, ts.Expression | ts.FunctionDeclaration | null>;

type Definition = ts.Expression | ts.FunctionDeclaration | { imported: string } | "unknown";

/** Where a name is declared, searching outwards from its use. */
function findDefinition(use: ts.Identifier): Definition {
  for (let scope: ts.Node | undefined = use.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((parameter) => bindsName(parameter.name, use.text))) return "unknown";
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

function returned(node: ts.Node): ts.Expression[] {
  if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) return [node.body];
  if (!ts.isArrowFunction(node) && !ts.isFunctionDeclaration(node) && !ts.isFunctionExpression(node)) return [];
  const found: ts.Expression[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isFunctionLike(child)) return;
    if (ts.isReturnStatement(child) && child.expression) found.push(child.expression);
    ts.forEachChild(child, visit);
  };
  if (node.body) ts.forEachChild(node.body, visit);
  return found;
}

function combine(left: string[], right: string[]): string[] {
  return left.flatMap((head) => right.map((tail) => head + tail)).slice(0, MAX_ALTERNATIVES);
}

/** True for expressions whose operands are read together with them. */
export function isComposite(node: ts.Node): node is ts.TemplateExpression | ts.BinaryExpression {
  return ts.isTemplateExpression(node)
    || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken);
}

/** Every string an expression can be, with `HOLE` for the parts this cannot follow. */
export function evaluate(node: ts.Expression, exports: Exports, depth = 0): string[] {
  if (depth > MAX_DEPTH) return [HOLE];
  const next = (child: ts.Expression) => evaluate(child, exports, depth + 1);
  const follow = (definition: Definition | null | undefined, call: boolean): string[] => {
    if (!definition || definition === "unknown") return [HOLE];
    if ("imported" in definition) return follow(exports.get(definition.imported), call);
    if (!call) return ts.isFunctionDeclaration(definition) ? [HOLE] : next(definition);
    const results = returned(definition).flatMap(next);
    return results.length > 0 ? results.slice(0, MAX_ALTERNATIVES) : [HOLE];
  };
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.reduce((text, span) => combine(combine(text, next(span.expression)), [span.literal.text]), [node.head.text]);
  }
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return combine(next(node.left), next(node.right));
    const either = [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken];
    return either.includes(node.operatorToken.kind) ? [...next(node.left), ...next(node.right)] : [HOLE];
  }
  if (ts.isConditionalExpression(node)) return [...next(node.whenTrue), ...next(node.whenFalse)];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
    return next(node.expression);
  }
  if (ts.isIdentifier(node)) return follow(findDefinition(node), false);
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) return follow(findDefinition(node.expression), true);
  return [HOLE];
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
