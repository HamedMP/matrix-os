/**
 * The blackboard validator (spec 2797 → Design rules the validator enforces).
 * Hard rules never bend. Taste rules are Matrix's defaults: a node may set one
 * aside with an `override` naming that rule, which only the owner's request
 * should cause (the compose turn records it; overrides never travel with a
 * gallery import). Right-chart and contrast are checked where their inputs
 * exist: chart choice is taught by the `matrix-blackboard` skill and scored by
 * tests/blackboard-evals, theme contrast is checked on space changes (C4).
 */
import {
  checkBinding,
  checkViewStructure,
  parseExpression,
  parseShape,
  type BlackboardView,
  type DataShape,
  type ViewNode,
} from "@matrix-os/contracts/blackboard";
import { APP_OS_OPERATIONS, isAppOsOperationName } from "@matrix-os/contracts/app-os";
import { BUILT_IN_MANIFESTS, type BlockManifest } from "@matrix-os/blocks/manifests";
import { expressionFields } from "./transforms.js";

export interface BlockCatalog {
  types: ReadonlySet<string>;
  manifest(type: string): BlockManifest<unknown> | undefined;
}

export type RuleKind = "hard" | "taste";

export interface ViewIssue {
  rule: string;
  kind: RuleKind;
  message: string;
  nodeId?: string;
}

/** The built-in catalog. Owner-made blocks (`owner.*`) join it in stage 5. */
export function createBlockCatalog(manifests: ReadonlyArray<BlockManifest<unknown>> = BUILT_IN_MANIFESTS): BlockCatalog {
  const byType = new Map(manifests.map((manifest) => [manifest.type, manifest]));
  return { types: new Set(byType.keys()), manifest: (type) => byType.get(type) };
}

const HOME_MAX_TOP_LEVEL = 7;
const VIEW_MAX_BLOCKS = 12;
const COPY_MAX = 40;
const FILLER = /^(welcome to|hello|hi there|lorem ipsum)\b/i;
const FIGURE = /\d[\d,.:]*/g;
const EMOJI = /\p{Extended_Pictographic}/u;
const FORMAT_KEYS = new Set(["format", "metaFormat"]);

function walk(root: ViewNode, visit: (node: ViewNode, parent: ViewNode | null, depth: number) => void): void {
  const stack: Array<[ViewNode, ViewNode | null, number]> = [[root, null, 0]];
  while (stack.length > 0) {
    const [node, parent, depth] = stack.pop()!;
    visit(node, parent, depth);
    for (const child of [...(node.children ?? [])].reverse()) stack.push([child, node, depth + 1]);
  }
}

/**
 * The declared output shape of each operation source. Derived sources, and
 * operations that declare no shape yet (B2 adds the rest), are `any`.
 */
function sourceShapes(view: BlackboardView): Record<string, DataShape> {
  const shapes: Record<string, DataShape> = {};
  for (const [name, source] of Object.entries(view.sources ?? {})) {
    if (!("op" in source) || !isAppOsOperationName(source.op)) continue;
    const declared = APP_OS_OPERATIONS[source.op].shape;
    if (declared) shapes[name] = parseShape(declared);
  }
  return shapes;
}

/** Fields of a source's rows (or record), or null when its shape does not list them. */
function knownFields(shape: DataShape | undefined): ReadonlySet<string> | null {
  const record = shape?.kind === "rows" || shape?.kind === "series" ? shape.of : shape;
  return record?.kind === "record" ? new Set(Object.keys(record.fields)) : null;
}

/** A field the binding names (`sum:cost`) that its source's declared rows do not have: it would draw nothing. */
function missingField(expression: string, shapes: Record<string, DataShape>): string | null {
  const used = expressionFields(expression);
  const known = used ? knownFields(shapes[used.root]) : null;
  return used && known ? used.fields.find((field) => !known.has(field)) ?? null : null;
}

function overridden(node: ViewNode, rule: string): boolean {
  return (node.override ?? []).some((entry) => entry.rule === rule);
}

function schemaKeys(schema: unknown): string[] {
  const shape = (schema as { shape?: Record<string, unknown> } | null)?.shape;
  return shape ? Object.keys(shape) : [];
}

/** Prop keys a block's object schema does not declare; none for schemas without a shape. */
function unknownPropKeys(schema: unknown, props: Record<string, unknown> | undefined): string[] {
  if (!props || !(schema as { shape?: unknown } | null)?.shape) return [];
  const known = new Set(schemaKeys(schema));
  return Object.keys(props).filter((key) => !known.has(key));
}

/** Every string inside props, except format pipes, with the key it sits under. */
function propStrings(value: unknown, key = ""): Array<{ key: string; text: string }> {
  if (typeof value === "string") return FORMAT_KEYS.has(key) ? [] : [{ key, text: value }];
  if (Array.isArray(value)) return value.flatMap((item) => propStrings(item, key));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([child, item]) => propStrings(item, child));
  return [];
}

function figuresNotTypedByOwner(text: string, ownerText: string): string[] {
  return (text.match(FIGURE) ?? []).filter((figure) => !ownerText.includes(figure));
}

function gridIssues(node: ViewNode, catalog: BlockCatalog): ViewIssue[] {
  const columns = typeof node.props?.columns === "number" ? node.props.columns : 12;
  const issues: ViewIssue[] = [];
  let row = 0;
  for (const child of node.children ?? []) {
    const span = Math.min(child.layout?.span ?? columns, columns);
    const minSpan = catalog.manifest(child.type)?.size.minSpan ?? 1;
    if (span < minSpan && !overridden(child, "grid-integrity")) {
      issues.push({ rule: "grid-integrity", kind: "taste", nodeId: child.id, message: `${child.type} needs at least ${minSpan} columns` });
    }
    if (row + span > columns) {
      if (row !== columns && !overridden(node, "grid-integrity")) {
        issues.push({ rule: "grid-integrity", kind: "taste", nodeId: node.id, message: "Each grid row should fill every column" });
      }
      row = 0;
    }
    row += span;
  }
  if (row !== 0 && row !== columns && !overridden(node, "grid-integrity")) {
    issues.push({ rule: "grid-integrity", kind: "taste", nodeId: node.id, message: "Each grid row should fill every column" });
  }
  return issues;
}

export function validateView(
  view: BlackboardView,
  options: { catalog: BlockCatalog; author: "owner" | "kernel"; ownerText?: string },
): ViewIssue[] {
  const { catalog } = options;
  const issues: ViewIssue[] = checkViewStructure(view, { knownTypes: catalog.types }).map((issue) => ({
    rule: issue.rule,
    kind: "hard" as const,
    message: issue.message,
    ...(issue.nodeId ? { nodeId: issue.nodeId } : {}),
  }));
  const shapes = sourceShapes(view);
  const heroes: ViewNode[] = [];
  let blocks = 0;
  let hasTabs = false;

  walk(view.root, (node) => {
    const manifest = catalog.manifest(node.type);
    if (node.type === "layout.tabs") hasTabs = true;
    if (!node.type.startsWith("layout.")) blocks += 1;
    if (node.emphasis === "hero") heroes.push(node);
    if (!manifest) return;

    // Hard: props, children, bindings, figures.
    if (!manifest.props.safeParse(node.props ?? {}).success) {
      issues.push({ rule: "props", kind: "hard", nodeId: node.id, message: `${node.type} has props it does not accept` });
    }
    // A prop the block does not have would be dropped and the change never seen; the owner's own edits keep theirs.
    const unknownProps = options.author === "kernel" ? unknownPropKeys(manifest.props, node.props) : [];
    if (unknownProps.length > 0) {
      const known = schemaKeys(manifest.props);
      issues.push({
        rule: "props", kind: "hard", nodeId: node.id,
        message: `${node.type} has no ${unknownProps.slice(0, 5).join(", ")}. Its props are: ${known.length > 0 ? known.join(", ") : "none"}. For a look no prop gives, change the theme or make a block.`,
      });
    }
    const childCount = node.children?.length ?? 0;
    const limits = manifest.children ?? { min: 0, max: 0 };
    const badType = limits.types && node.children?.some((child) => !limits.types!.includes(child.type));
    if (childCount < limits.min || childCount > limits.max || badType) {
      issues.push({ rule: "children", kind: "hard", nodeId: node.id, message: `${node.type} takes ${limits.min} to ${limits.max} children` });
    }
    for (const [prop, expression] of Object.entries(node.bind ?? {})) {
      if (!Object.hasOwn(manifest.binds, prop)) {
        issues.push({ rule: "unknown-binding", kind: "hard", nodeId: node.id, message: `${node.type} has no bindable ${prop}` });
      } else if (!parseExpression(expression).ok) {
        issues.push({ rule: "expression", kind: "hard", nodeId: node.id, message: `The binding for ${prop} is not a valid expression` });
      } else {
        const misfit = checkBinding({ nodeId: node.id, prop, expression, accepts: manifest.binds[prop]!, sources: shapes });
        if (misfit) issues.push({ rule: misfit.rule, kind: "hard", nodeId: node.id, message: misfit.message });
        const missing = missingField(expression, shapes);
        if (missing) issues.push({ rule: "binding-field", kind: "hard", nodeId: node.id, message: `The binding for ${prop} names ${missing}, which its source does not have` });
      }
    }
    if (options.author === "kernel") {
      const invented = propStrings(node.props ?? {}).flatMap(({ text }) => figuresNotTypedByOwner(text, options.ownerText ?? ""));
      if (invented.length > 0) {
        issues.push({ rule: "numbers-from-data", kind: "hard", nodeId: node.id, message: "Figures must come from a binding" });
      }
    }

    // Taste: copy.
    if (!overridden(node, "copy")) {
      for (const key of manifest.copy ?? []) {
        const text = node.props?.[key];
        if (typeof text !== "string" || text.length === 0) continue;
        const emojiNotAsked = EMOJI.test(text) && !EMOJI.test(options.ownerText ?? "");
        if (text.length > COPY_MAX || FILLER.test(text) || text[0] !== text[0]!.toUpperCase() || emojiNotAsked) {
          issues.push({ rule: "copy", kind: "taste", nodeId: node.id, message: "Labels are sentence case, 40 characters or fewer, with no filler" });
          break;
        }
      }
    }
    if (node.type === "layout.grid") issues.push(...gridIssues(node, catalog));
  });

  // Taste: one hero, restraint.
  for (const hero of heroes.slice(1)) {
    if (!overridden(hero, "one-hero")) issues.push({ rule: "one-hero", kind: "taste", nodeId: hero.id, message: "A view leads with one hero block" });
  }
  const topLevel = (view.root.children ?? []).length;
  if (!overridden(view.root, "restraint")) {
    if (view.kind === "os" && topLevel > HOME_MAX_TOP_LEVEL) {
      issues.push({ rule: "restraint", kind: "taste", nodeId: view.root.id, message: `A home view holds at most ${HOME_MAX_TOP_LEVEL} blocks` });
    } else if (!hasTabs && blocks > VIEW_MAX_BLOCKS) {
      issues.push({ rule: "restraint", kind: "taste", nodeId: view.root.id, message: `A view without tabs holds at most ${VIEW_MAX_BLOCKS} blocks` });
    }
  }
  return issues;
}

/** Adapts the validator to the repository's write-time hook. */
export function viewValidator(catalog: BlockCatalog) {
  return (view: BlackboardView, author: "owner" | "kernel", turnText?: string) =>
    validateView(view, { catalog, author, ownerText: turnText }).map(({ rule, message, nodeId }) => ({ rule, message, ...(nodeId ? { nodeId } : {}) }));
}
