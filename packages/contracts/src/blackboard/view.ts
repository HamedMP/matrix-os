/** Views and their sources (spec 2797 → View spec, Data layer → Source rules). */
import { z } from "zod/v4";
import { SAFE_SLUG } from "#contract-primitives";
import { BLACKBOARD_LIMITS } from "#blackboard/limits";
import { OWNER_BLOCK_TYPE, OperationNameSchema, ViewNodeSchema, type ViewNode } from "#blackboard/node";

export const ViewIdSchema = z.string().regex(/^view_[0-9A-HJKMNP-TV-Z]{8,26}$/, "View ids are view_ plus a ULID");
export const VIEW_KINDS = ["os", "app", "panel", "chat", "bot"] as const;
export const ViewKindSchema = z.enum(VIEW_KINDS);

const SourceNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);
const FieldSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
const AppSlugSchema = z.string().regex(SAFE_SLUG);

export const TransformStepSchema = z.union([
  z.strictObject({
    groupBy: FieldSchema,
    sum: FieldSchema.optional(),
    avg: FieldSchema.optional(),
    min: FieldSchema.optional(),
    max: FieldSchema.optional(),
    count: z.literal(true).optional(),
  }),
  z.strictObject({ sort: z.string().regex(/^-?[A-Za-z_][A-Za-z0-9_]{0,63}$/) }),
  z.strictObject({ limit: z.int().min(1).max(BLACKBOARD_LIMITS.maxTransformRows) }),
  z.strictObject({ filter: z.strictObject({ field: FieldSchema, eq: z.union([z.string().max(200), z.number(), z.boolean()]) }) }),
  z.strictObject({ pick: z.array(FieldSchema).min(1).max(20) }),
  z.strictObject({ bucket: z.strictObject({ unit: z.enum(["day", "week", "month"]), field: FieldSchema }) }),
  z.strictObject({ join: z.strictObject({ source: SourceNameSchema, on: FieldSchema }) }),
]);

export const OperationSourceSchema = z.strictObject({
  op: OperationNameSchema,
  input: z.record(z.string().max(40), z.unknown()).optional(),
  live: z.boolean().optional(),
  public: z.boolean().optional(),
});

export const DerivedSourceSchema = z.strictObject({
  from: SourceNameSchema,
  transform: z.array(TransformStepSchema).max(BLACKBOARD_LIMITS.maxTransformSteps),
  public: z.boolean().optional(),
});

export const SourceSchema = z.union([OperationSourceSchema, DerivedSourceSchema]);
export type Source = z.infer<typeof SourceSchema>;

export const ViewSchema = z.strictObject({
  id: ViewIdSchema,
  kind: ViewKindSchema,
  name: z.string().trim().min(1).max(60),
  /** Apps whose tables `db.*` sources and actions may name (spec → Source rules). */
  apps: z.array(AppSlugSchema).max(BLACKBOARD_LIMITS.maxApps).default([]),
  state: z.record(z.string().max(40), z.unknown()).optional(),
  sources: z
    .record(SourceNameSchema, SourceSchema)
    .refine((sources) => Object.keys(sources).length <= BLACKBOARD_LIMITS.maxSources, "Too many sources")
    .default({}),
  root: ViewNodeSchema,
});
export interface BlackboardView {
  id: string;
  kind: z.infer<typeof ViewKindSchema>;
  name: string;
  apps?: string[];
  state?: Record<string, unknown>;
  sources: Record<string, Source>;
  root: ViewNode;
}

export type StructureRule =
  | "max-bytes"
  | "max-nodes"
  | "max-depth"
  | "duplicate-node-id"
  | "unknown-type"
  | "app-not-allowed"
  | "unknown-source"
  | "source-cycle";

export interface StructureIssue {
  rule: StructureRule;
  message: string;
  nodeId?: string;
  source?: string;
}

const encoder = new TextEncoder();

/**
 * Structural checks that a schema cannot express. Iterative, so an adversarial
 * depth cannot overflow the stack. Returns every issue found, empty when valid.
 */
export function checkViewStructure(view: BlackboardView, options: { knownTypes?: ReadonlySet<string> } = {}): StructureIssue[] {
  const issues: StructureIssue[] = [];
  if (encoder.encode(JSON.stringify(view)).length > BLACKBOARD_LIMITS.maxViewBytes) {
    issues.push({ rule: "max-bytes", message: "The view is larger than 256 KB" });
  }

  const seen = new Set<string>();
  let count = 0;
  let depthReported = false;
  const stack: Array<{ node: ViewNode; depth: number }> = [{ node: view.root, depth: 1 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    count += 1;
    if (depth > BLACKBOARD_LIMITS.maxDepth && !depthReported) {
      depthReported = true;
      issues.push({ rule: "max-depth", nodeId: node.id, message: `Views may nest at most ${BLACKBOARD_LIMITS.maxDepth} levels` });
    }
    if (seen.has(node.id)) issues.push({ rule: "duplicate-node-id", nodeId: node.id, message: "Node ids must be unique in a view" });
    seen.add(node.id);
    if (options.knownTypes && !options.knownTypes.has(node.type) && !OWNER_BLOCK_TYPE.test(node.type)) {
      issues.push({ rule: "unknown-type", nodeId: node.id, message: `${node.type} is not a registered block` });
    }
    for (const child of node.children ?? []) stack.push({ node: child, depth: depth + 1 });
  }
  if (count > BLACKBOARD_LIMITS.maxNodes) {
    issues.push({ rule: "max-nodes", message: `Views may hold at most ${BLACKBOARD_LIMITS.maxNodes} nodes` });
  }

  issues.push(...checkSources(view));
  return issues;
}

function checkSources(view: BlackboardView): StructureIssue[] {
  const issues: StructureIssue[] = [];
  const apps = new Set(view.apps ?? []);
  const sources = view.sources ?? {};
  for (const [name, source] of Object.entries(sources)) {
    if ("op" in source && source.op.startsWith("db.")) {
      const app = source.input?.app;
      if (typeof app !== "string" || !apps.has(app)) {
        issues.push({ rule: "app-not-allowed", source: name, message: "This view may not read that app's tables" });
      }
    }
    if ("from" in source) {
      if (!Object.hasOwn(sources, source.from)) {
        issues.push({ rule: "unknown-source", source: name, message: `${source.from} is not a source in this view` });
        continue;
      }
      const visited = new Set([name]);
      let current: Source | undefined = sources[source.from];
      let currentName = source.from;
      while (current && "from" in current) {
        if (visited.has(currentName)) {
          issues.push({ rule: "source-cycle", source: name, message: "Sources may not depend on themselves" });
          break;
        }
        visited.add(currentName);
        currentName = current.from;
        current = sources[currentName];
      }
    }
  }
  return issues;
}

/** Returns the view with `slug` in its apps list (a composed app reads its own tables). */
export function ensureViewApp<T extends { apps?: string[] }>(view: T, slug: string): T & { apps: string[] } {
  const apps = view.apps ?? [];
  return { ...view, apps: apps.includes(slug) ? apps : [...apps, slug] };
}

export type ParseViewResult =
  | { ok: true; view: z.output<typeof ViewSchema> }
  | { ok: false; issues: Array<{ rule: StructureRule | "schema"; message: string }> };

/**
 * Entry point for untrusted views: bounds size and depth iteratively before the
 * recursive schema runs, then checks structure. Routes and kernel tools use this.
 */
export function parseView(raw: unknown, options: { knownTypes?: ReadonlySet<string> } = {}): ParseViewResult {
  let bytes: number;
  try {
    bytes = encoder.encode(JSON.stringify(raw)).length;
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return { ok: false, issues: [{ rule: "schema", message: "The view is not valid JSON" }] };
    throw error;
  }
  if (bytes > BLACKBOARD_LIMITS.maxViewBytes) return { ok: false, issues: [{ rule: "max-bytes", message: "The view is larger than 256 KB" }] };
  if (jsonDepth(raw) > BLACKBOARD_LIMITS.maxDepth * 4 + 8) {
    return { ok: false, issues: [{ rule: "max-depth", message: `Views may nest at most ${BLACKBOARD_LIMITS.maxDepth} levels` }] };
  }
  const parsed = ViewSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: [{ rule: "schema", message: "The view does not match the view schema" }] };
  const issues = checkViewStructure(parsed.data as BlackboardView, options);
  return issues.length > 0 ? { ok: false, issues } : { ok: true, view: parsed.data };
}

/** Maximum nesting of arrays and objects, computed without recursion. */
function jsonDepth(value: unknown): number {
  let max = 0;
  const stack: Array<[unknown, number]> = [[value, 1]];
  while (stack.length > 0) {
    const [current, depth] = stack.pop()!;
    if (typeof current !== "object" || current === null) continue;
    max = Math.max(max, depth);
    for (const child of Object.values(current)) stack.push([child, depth + 1]);
  }
  return max;
}
