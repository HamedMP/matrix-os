/**
 * DataShape (spec 2797 → Component registry → Contract): a small type language
 * the validator uses to prove a binding's data fits the block before saving.
 */
import { parseExpression, type Expression } from "#blackboard/expr";

export type ScalarKind = "number" | "string" | "date" | "boolean" | "any" | "tree";

export type DataShape =
  | { kind: ScalarKind }
  | { kind: "rows"; of: DataShape }
  | { kind: "series"; of: DataShape }
  | { kind: "record"; fields: Record<string, DataShape> }
  | { kind: "stream"; of: string };

/** Internal: rows grouped by `bucket`, before an aggregate. Never stored. */
type InferredShape = DataShape | { kind: "groups" };

const SCALARS = new Set<ScalarKind>(["number", "string", "date", "boolean", "any", "tree"]);
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_SHAPE_LENGTH = 1024;
const ANY: DataShape = { kind: "any" };

export class ShapeSyntaxError extends Error {}

/** Parses `number`, `rows<{date: date, value: number}>`, `series<number>`, `stream<message>`. */
export function parseShape(source: string): DataShape {
  if (source.length > MAX_SHAPE_LENGTH) throw new ShapeSyntaxError("shape too long");
  let index = 0;
  const skip = () => {
    while (source[index] === " ") index += 1;
  };
  const expect = (char: string) => {
    skip();
    if (source[index] !== char) throw new ShapeSyntaxError(`expected ${char}`);
    index += 1;
  };
  const name = () => {
    skip();
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index));
    if (!match || !NAME.test(match[0])) throw new ShapeSyntaxError("expected a name");
    index += match[0].length;
    return match[0];
  };
  const shape = (depth: number): DataShape => {
    if (depth > 6) throw new ShapeSyntaxError("shape too deep");
    skip();
    if (source[index] === "{") {
      index += 1;
      const fields: Record<string, DataShape> = {};
      skip();
      while (source[index] !== "}") {
        const key = name();
        expect(":");
        fields[key] = shape(depth + 1);
        skip();
        if (source[index] === ",") index += 1;
        else if (source[index] !== "}") throw new ShapeSyntaxError("expected , or }");
        skip();
      }
      index += 1;
      return { kind: "record", fields };
    }
    const word = name();
    if (word === "rows" || word === "series") {
      expect("<");
      const of = shape(depth + 1);
      expect(">");
      return { kind: word, of };
    }
    if (word === "stream") {
      expect("<");
      const of = name();
      expect(">");
      return { kind: "stream", of };
    }
    if (SCALARS.has(word as ScalarKind)) return { kind: word as ScalarKind };
    throw new ShapeSyntaxError(`unknown shape ${word}`);
  };
  const result = shape(0);
  skip();
  if (index !== source.length) throw new ShapeSyntaxError("unexpected trailing text");
  return result;
}

export function describeShape(shape: DataShape): string {
  switch (shape.kind) {
    case "rows": case "series": return `${shape.kind}<${describeShape(shape.of)}>`;
    case "stream": return `stream<${shape.of}>`;
    case "record": return `{${Object.entries(shape.fields).map(([key, value]) => `${key}: ${describeShape(value)}`).join(", ")}}`;
    default: return shape.kind;
  }
}

/** True when data of shape `provided` can feed a prop that accepts `target`. */
export function shapeAccepts(target: DataShape, provided: DataShape): boolean {
  if (target.kind === "any" || provided.kind === "any") return true;
  switch (target.kind) {
    case "rows": case "series":
      return provided.kind === target.kind && shapeAccepts(target.of, provided.of);
    case "stream":
      return provided.kind === "stream" && provided.of === target.of;
    case "record":
      return provided.kind === "record" && Object.entries(target.fields).every(([key, value]) => {
        const actual = provided.fields[key];
        return actual !== undefined && shapeAccepts(value, actual);
      });
    default:
      return provided.kind === target.kind;
  }
}

function fieldShape(shape: InferredShape, name: string): DataShape {
  return shape.kind === "record" ? shape.fields[name] ?? ANY : ANY;
}

function inferParsed(expression: Expression, sources: Record<string, DataShape>): InferredShape {
  const [root, ...rest] = expression.path;
  let shape: InferredShape = rest.length === 0 && Object.hasOwn(sources, root!) ? sources[root!]! : ANY;
  for (const pipe of expression.pipes) {
    const arg = pipe.args[0] ?? "";
    switch (pipe.name) {
      case "count": case "sum": case "avg": case "min": case "max":
        if (shape.kind === "groups") shape = { kind: "rows", of: { kind: "record", fields: { date: { kind: "date" }, value: { kind: "number" } } } };
        else shape = shape.kind === "rows" ? { kind: "number" } : ANY;
        break;
      case "bucket":
        shape = shape.kind === "rows" ? { kind: "groups" } : ANY;
        break;
      case "first": case "last":
        shape = shape.kind === "rows" ? shape.of : ANY;
        break;
      case "pick":
        if (shape.kind === "rows") shape = { kind: "series", of: fieldShape(shape.of, arg) };
        else shape = fieldShape(shape, arg);
        break;
      case "filter": case "sort": case "limit": case "default":
        break;
      default:
        shape = { kind: "string" };
    }
  }
  return shape.kind === "groups" ? ANY : shape;
}

/** What an expression produces, given the shapes of the view's sources. Unknown roots are `any`. */
export function inferExpressionShape(source: string, sources: Record<string, DataShape>): DataShape {
  const parsed = parseExpression(source);
  if (!parsed.ok) return ANY;
  return inferParsed(parsed.expression, sources) as DataShape;
}

export interface BindingIssue {
  nodeId: string;
  rule: "binding-shape" | "expression";
  message: string;
}

export function checkBinding(input: {
  nodeId: string;
  prop: string;
  expression: string;
  accepts: DataShape;
  sources: Record<string, DataShape>;
}): BindingIssue | null {
  const parsed = parseExpression(input.expression);
  if (!parsed.ok) {
    return { nodeId: input.nodeId, rule: "expression", message: `The binding for ${input.prop} is not a valid expression` };
  }
  const provided = inferParsed(parsed.expression, input.sources) as DataShape;
  if (shapeAccepts(input.accepts, provided)) return null;
  return {
    nodeId: input.nodeId,
    rule: "binding-shape",
    message: `${input.prop} expects ${describeShape(input.accepts)} but the binding gives ${describeShape(provided)}`,
  };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/**
 * True when a concrete value has `shape`: how a test or the gateway proves an
 * operation's real output is what it declares. A `stream` is checked per event,
 * so any object fits it.
 */
export function valueMatchesShape(value: unknown, shape: DataShape, depth = 0): boolean {
  if (depth > 8) return false;
  switch (shape.kind) {
    case "any": case "tree": return true;
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "string": return typeof value === "string";
    case "boolean": return typeof value === "boolean";
    case "date": return typeof value === "string" && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value));
    case "stream": return typeof value === "object" && value !== null && !Array.isArray(value);
    case "rows": case "series":
      return Array.isArray(value) && value.every((item) => valueMatchesShape(item, shape.of, depth + 1));
    case "record":
      return typeof value === "object" && value !== null && !Array.isArray(value)
        && Object.entries(shape.fields).every(([key, field]) => valueMatchesShape((value as Record<string, unknown>)[key], field, depth + 1));
  }
}
