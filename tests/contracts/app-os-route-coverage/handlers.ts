import ts from "typescript";
import { asFunction, returned, type RouteFunction } from "./definitions.js";
import { calledFunction, valueOf } from "./evaluate.js";
import type { Modules } from "./modules.js";

/** The expression a name stands for, or the expression itself. */
function resolved(node: ts.Expression, modules: Modules): ts.Node | undefined {
  return ts.isIdentifier(node) ? valueOf(node, modules) : node;
}

/** Whether a handler calls `upgradeWebSocket`: as itself, in its body, by name, or in the function that makes it. */
export function upgrades(handler: ts.Expression, modules: Modules): boolean {
  const isUpgrade = (node: ts.Node): boolean => {
    if (!ts.isCallExpression(node)) return false;
    const { expression: callee } = node;
    return (ts.isPropertyAccessExpression(callee) ? callee.name : callee).getText() === "upgradeWebSocket";
  };
  const contains = (node: ts.Node): boolean => isUpgrade(node) || ts.forEachChild(node, contains) === true;
  const value = resolved(handler, modules);
  const maker = value && ts.isCallExpression(value) ? calledFunction(value.expression, modules) : null;
  return (value !== undefined && contains(value)) || (maker !== null && contains(maker));
}

/** Whether a handler is middleware: it takes `next`, or it is Hono's body limit. */
export function passesOn(handler: ts.Expression, modules: Modules): boolean {
  const value = resolved(handler, modules);
  if (value && ts.isCallExpression(value)) return ts.isIdentifier(value.expression) && value.expression.text === "bodyLimit";
  return (asFunction(value)?.parameters.length ?? 0) > 1;
}

const EITHER = new Set([ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);

/** Whether every result is an error reply or nothing. Anything else counts as an answer. */
export function refuses(handler: ts.Expression, modules: Modules): boolean {
  const seen = new Set<RouteFunction>();
  const all = (target: RouteFunction | null): boolean => {
    if (!target || seen.has(target)) return false;
    seen.add(target);
    const results = returned(target);
    return results.length > 0 && results.every(refusal);
  };
  const refusal = (node: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)) return refusal(node.expression);
    if (ts.isConditionalExpression(node)) return refusal(node.whenTrue) && refusal(node.whenFalse);
    if (ts.isBinaryExpression(node)) return EITHER.has(node.operatorToken.kind) && refusal(node.left) && refusal(node.right);
    if (node.kind === ts.SyntaxKind.NullKeyword) return true;
    if (!ts.isCallExpression(node)) return false;
    const status = node.arguments[1];
    const replies = ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "json";
    return replies ? status !== undefined && ts.isNumericLiteral(status) && Number(status.text) >= 400 : all(calledFunction(node.expression, modules));
  };
  return all(asFunction(resolved(handler, modules)));
}
