import ts from "typescript";
import { asFunction, returned } from "./definitions.js";
import { evaluate, valueOf } from "./evaluate.js";
import type { Modules } from "./modules.js";

/** Names that open a WebSocket or hold its address: `NativeWebSocket`, `buildAuthenticatedWebSocketUrl`, `terminalWsUrl`, `wsBaseUrl`. */
const SOCKET_NAME = /(?:WebSocket(?:Url)?|ws(?:Base)?Url|socketUrl)$/i;
const SOCKET_SCHEME = /^wss?(?::|$)/;

function nameOf(node: ts.Node | undefined): string {
  if (node && ts.isPropertyAccessExpression(node)) return node.name.text;
  return node && ts.isIdentifier(node) ? node.text : "";
}

function unwrapped(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isAwaitExpression(node) || ts.isNonNullExpression(node) ? unwrapped(node.expression) : node;
}

/** What a name stands for, or the expression itself. */
function resolved(node: ts.Expression, modules: Modules): ts.Expression {
  const value = ts.isIdentifier(node) ? valueOf(node, modules) : undefined;
  return unwrapped(value && !ts.isFunctionDeclaration(value) ? value : node);
}

const MAX_DEPTH = 6;

/** The text of an address, also when it is a `URL`, or a `URL` turned into text. */
function addresses(node: ts.Expression, modules: Modules, depth = 0): string[] {
  if (depth > MAX_DEPTH) return [];
  const value = resolved(unwrapped(node), modules);
  if (ts.isNewExpression(value) && nameOf(value.expression) === "URL" && value.arguments?.[0]) return evaluate(value.arguments[0], modules);
  if (ts.isCallExpression(value) && nameOf(value.expression) === "toString") return addresses((value.expression as ts.PropertyAccessExpression).expression, modules, depth + 1);
  if (ts.isPropertyAccessExpression(value) && value.name.text === "href") return addresses(value.expression, modules, depth + 1);
  return evaluate(value, modules);
}

/** Whether a joined address starts from a socket origin: one named so, or one whose scheme `replace()` changes. */
function startsAsSocket(node: ts.TemplateExpression | ts.BinaryExpression, modules: Modules): boolean {
  const start = ts.isTemplateExpression(node) ? (node.head.text === "" ? node.templateSpans[0]!.expression : undefined) : node.left;
  if (!start) return false;
  const value = resolved(start, modules);
  const scheme = ts.isCallExpression(value) && nameOf(value.expression) === "replace" ? value.arguments[1] : undefined;
  return SOCKET_NAME.test(nameOf(start)) || (scheme !== undefined && ts.isStringLiteralLike(scheme) && SOCKET_SCHEME.test(scheme.text));
}

/** The addresses that a node shows to be opened as a WebSocket. */
export function socketAddresses(node: ts.Node, modules: Modules): string[] {
  if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
    const address = node.arguments?.[0];
    if (!address) return [];
    // const Native = WebSocket as unknown as NativeConstructor
    const opens = SOCKET_NAME.test(nameOf(node.expression)) || (ts.isNewExpression(node) && SOCKET_NAME.test(nameOf(resolved(node.expression, modules))));
    return opens ? addresses(address, modules) : [];
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    // url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    const { left, right } = node;
    const changes = ts.isPropertyAccessExpression(left) && left.name.text === "protocol" && evaluate(right, modules).some((text) => SOCKET_SCHEME.test(text));
    return changes ? addresses(left.expression, modules) : [];
  }
  if (ts.isTemplateExpression(node) || ts.isBinaryExpression(node)) return startsAsSocket(node, modules) ? evaluate(node, modules) : [];
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isVariableDeclaration(node))
    && SOCKET_NAME.test(nameOf(node.name))) {
    const target = ts.isVariableDeclaration(node) ? asFunction(node.initializer) : node;
    if (target) return returned(target).flatMap((result) => addresses(result, modules));
    return ts.isVariableDeclaration(node) && node.initializer ? addresses(node.initializer, modules) : [];
  }
  return [];
}
