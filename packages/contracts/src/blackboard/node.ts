/** View nodes (spec 2797 → View spec → Field rules, Protected core, Design rules). */
import { z } from "zod/v4";
import { BLACKBOARD_LIMITS } from "#blackboard/limits";

export const NodeIdSchema = z.string().regex(/^n_[a-z0-9_]{1,48}$/, "Node ids are n_ plus a lowercase slug");
export type NodeId = z.infer<typeof NodeIdSchema>;

export const TurnIdSchema = z.string().regex(/^turn_[0-9A-Za-z]{8,40}$/);

/**
 * Host-owned surfaces (spec → Protected core). No view may contain a node of
 * these types, so no view can draw the composer or a trust prompt.
 */
export function isHostOwnedType(type: string): boolean {
  return type === "composer" || type.startsWith("host.") || type.startsWith("trust.");
}

const BUILT_IN_TYPE = /^[a-z]+(\.[a-z]+){0,2}$/;
export const OWNER_BLOCK_TYPE = /^owner\.[a-z0-9]+(-[a-z0-9]+){0,7}$/;

export const BlockTypeSchema = z
  .string()
  .max(64)
  .refine((type) => BUILT_IN_TYPE.test(type) || OWNER_BLOCK_TYPE.test(type), "Unknown block type format")
  .refine((type) => !isHostOwnedType(type), "Host-owned surfaces cannot be view nodes");

/** Taste rules the owner may set aside by asking (spec → Design rules). Hard rules are not listed, so they cannot be overridden. */
export const TASTE_RULES = ["one-hero", "restraint", "right-chart", "grid-integrity", "copy", "contrast"] as const;
export const TasteRuleSchema = z.enum(TASTE_RULES);

export const TasteOverrideSchema = z.strictObject({ rule: TasteRuleSchema, turnId: TurnIdSchema });

/** Host ops never leave the browser; every other op is an App OS operation name. */
export const HOST_ACTION_OPS = ["view.open", "view.back", "state.set", "toast"] as const;
const OPERATION_NAME = /^[a-z]+(\.[a-z]+){1,3}$/;
export const OperationNameSchema = z
  .string()
  .max(64)
  .refine((op) => op === "toast" || OPERATION_NAME.test(op), "Invalid operation name");

const KeySchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);

export const ActionSchema = z.strictObject({
  op: OperationNameSchema,
  input: z.record(KeySchema, z.unknown()).optional(),
  confirm: z.boolean().optional(),
});
export type Action = z.infer<typeof ActionSchema>;

export const NodeLayoutSchema = z.strictObject({
  span: z.int().min(1).max(12).optional(),
  rowSpan: z.int().min(1).max(12).optional(),
  x: z.int().min(0).max(10_000).optional(),
  y: z.int().min(0).max(10_000).optional(),
  w: z.int().min(1).max(10_000).optional(),
  h: z.int().min(1).max(10_000).optional(),
  ring: z.int().min(0).max(8).optional(),
  angle: z.number().min(0).max(360).optional(),
  size: z.enum(["sm", "md", "lg", "fill"]).optional(),
});

export const BindingExpressionSchema = z.string().min(1).max(BLACKBOARD_LIMITS.exprMaxLength);

function maxEntries<T extends z.ZodType>(schema: T, max: number, label: string) {
  return schema.refine((value) => Object.keys(value as object).length <= max, `Too many ${label}`);
}

export interface ViewNode {
  id: string;
  type: string;
  props?: Record<string, unknown>;
  bind?: Record<string, string>;
  actions?: Record<string, Action>;
  layout?: z.infer<typeof NodeLayoutSchema>;
  emphasis?: "hero";
  override?: Array<z.infer<typeof TasteOverrideSchema>>;
  children?: ViewNode[];
}

/**
 * Recursive node schema. Parse untrusted input with `parseView`, which checks
 * depth and size iteratively first so this recursion stays shallow.
 */
export const ViewNodeSchema: z.ZodType<ViewNode> = z.lazy(() =>
  z.strictObject({
    id: NodeIdSchema,
    type: BlockTypeSchema,
    props: maxEntries(z.record(KeySchema, z.unknown()), 40, "props").optional(),
    bind: maxEntries(z.record(KeySchema, BindingExpressionSchema), BLACKBOARD_LIMITS.maxBindings, "bindings").optional(),
    actions: maxEntries(z.record(KeySchema, ActionSchema), BLACKBOARD_LIMITS.maxActions, "actions").optional(),
    layout: NodeLayoutSchema.optional(),
    emphasis: z.literal("hero").optional(),
    override: z.array(TasteOverrideSchema).max(BLACKBOARD_LIMITS.maxOverrides).optional(),
    children: z.array(ViewNodeSchema).max(BLACKBOARD_LIMITS.maxChildren).optional(),
  }),
);
