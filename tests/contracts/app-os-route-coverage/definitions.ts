import ts from "typescript";

export type Exported = ts.Expression | ts.FunctionDeclaration;
export type RouteFunction = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration;

export type Definition =
  | { kind: "value"; value: Exported }
  | { kind: "parameter"; parameter: ts.ParameterDeclaration }
  /** A name taken out of an object or list, a rest parameter, or a variable declared without a value. */
  | { kind: "binding"; binding: ts.BindingElement | ts.VariableDeclaration | ts.ParameterDeclaration }
  | { kind: "import"; name: string; from: string };

/** The plain or destructured declaration of a name. */
function bound(declaration: ts.ParameterDeclaration | ts.VariableDeclaration | ts.BindingElement, text: string): typeof declaration | null {
  if (ts.isIdentifier(declaration.name)) return declaration.name.text === text ? declaration : null;
  for (const element of declaration.name.elements) {
    const found = ts.isBindingElement(element) ? bound(element, text) : null;
    if (found) return found;
  }
  return null;
}

const definitions = new WeakMap<ts.Identifier, Definition | null>();

/** Where a name is declared, searching outwards from its use. */
export function findDefinition(use: ts.Identifier): Definition | null {
  let found = definitions.get(use);
  if (found === undefined) definitions.set(use, found = searchDefinition(use));
  return found;
}

function searchDefinition(use: ts.Identifier): Definition | null {
  for (let scope: ts.Node | undefined = use.parent; scope; scope = scope.parent) {
    if (ts.isForOfStatement(scope) && ts.isVariableDeclarationList(scope.initializer)) {
      for (const declaration of scope.initializer.declarations) {
        const binding = bound(declaration, use.text);
        if (binding) return { kind: "binding", binding };
      }
    }
    if (ts.isFunctionLike(scope)) {
      for (const parameter of scope.parameters) {
        const found = bound(parameter, use.text);
        if (found) return ts.isParameter(found) && !found.dotDotDotToken ? { kind: "parameter", parameter: found } : { kind: "binding", binding: found };
      }
    }
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isModuleBlock(scope) && !ts.isCaseClause(scope)) continue;
    for (const statement of scope.statements) {
      const found = definitionIn(statement, use.text);
      if (found) return found;
    }
  }
  return null;
}

export function definitionIn(statement: ts.Statement, text: string): Definition | null {
  if (ts.isVariableStatement(statement)) {
    for (const declaration of statement.declarationList.declarations) {
      const found = bound(declaration, text);
      if (!found || ts.isParameter(found)) continue;
      return ts.isVariableDeclaration(found) && found.initializer ? { kind: "value", value: found.initializer } : { kind: "binding", binding: found };
    }
  }
  if (ts.isFunctionDeclaration(statement) && statement.name?.text === text) return { kind: "value", value: statement };
  if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
    const bindings = statement.importClause?.namedBindings;
    const specifier = bindings && ts.isNamedImports(bindings) ? bindings.elements.find((element) => element.name.text === text) : undefined;
    if (specifier) return { kind: "import", name: (specifier.propertyName ?? specifier.name).text, from: statement.moduleSpecifier.text };
  }
  return null;
}

/** The function an expression is, also inside `useCallback`. */
export function asFunction(node: ts.Node | undefined): RouteFunction | null {
  if (!node) return null;
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useCallback") return asFunction(node.arguments[0]);
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node) ? node : null;
}

/** The expressions a function returns. */
export function returned(node: RouteFunction | ts.GetAccessorDeclaration): ts.Expression[] {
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
