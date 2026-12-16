/**
 * Host ops from block events (spec 2797 → Actions). Four ops never leave the
 * browser: `view.open` opens another view of the owner's space, `view.back`
 * goes back one step, `state.set` writes the view's saved state, and `toast`
 * draws a short notice in the host layer. The action is the one stored on the
 * node; the block's event only fills its `{{ }}` templates, with the event's
 * fields (`{{ id }}`, `{{ value }}`), `{{ row.x }}`, `{{ params.x }}` and
 * `{{ state.x }}`. Every input is checked against a bounded schema after it is
 * filled: anything else runs nothing.
 */
import { z } from "zod/v4";
import {
  evaluateExpression,
  HOST_ACTION_OPS,
  renderTemplate,
  ViewIdSchema,
  type BlackboardView,
  type JsonPatchOp,
  type ViewNode,
} from "@matrix-os/contracts/blackboard";

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const WHOLE_SLOT = /^\{\{\s*([^{}]{1,1024}?)\s*\}\}$/;
/** Keys one `state.set` may write, and the most its values may hold in all. */
export const MAX_STATE_KEYS = 16;
export const MAX_STATE_BYTES = 4 * 1024;
export const TOAST_MAX_LENGTH = 120;

const StateValueSchema = z.union([z.string().max(1_000), z.number().finite(), z.boolean(), z.null()]);
const StateValuesSchema = z
  .record(z.string().regex(KEY), StateValueSchema)
  .refine((values) => {
    const count = Object.keys(values).length;
    return count > 0 && count <= MAX_STATE_KEYS;
  }, "state.set writes one to 16 keys")
  .refine((values) => new TextEncoder().encode(JSON.stringify(values)).length <= MAX_STATE_BYTES, "state.set values are too large");

const ParamsSchema = z
  .record(z.string().regex(KEY), z.union([z.string().max(200), z.number().finite(), z.boolean(), z.null()]))
  .refine((params) => Object.keys(params).length <= 8, "Too many params");

const HostOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("view.open"), input: z.strictObject({ view: ViewIdSchema, params: ParamsSchema.optional() }) }),
  z.strictObject({ op: z.literal("view.back"), input: z.strictObject({}) }),
  z.strictObject({ op: z.literal("state.set"), input: StateValuesSchema }),
  z.strictObject({
    op: z.literal("toast"),
    input: z.strictObject({
      // Control characters would let a notice fake line breaks or hide text.
      message: z.string().trim().min(1).max(TOAST_MAX_LENGTH).regex(/^[^\p{Cc}]+$/u),
      tone: z.enum(["done", "needs-you", "failed"]).optional(),
    }),
  }),
]);

export type HostOp = z.infer<typeof HostOpSchema>;
export type HostToast = Extract<HostOp, { op: "toast" }>["input"];
export type StateValues = Extract<HostOp, { op: "state.set" }>["input"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function findNode(root: ViewNode, id: string): ViewNode | null {
  const stack: ViewNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.id === id) return node;
    stack.push(...(node.children ?? []));
  }
  return null;
}

export function isHostOp(op: string): boolean {
  return (HOST_ACTION_OPS as readonly string[]).includes(op);
}

function fill(value: unknown, data: Record<string, unknown>, depth = 0): unknown {
  if (depth > 8) return null;
  if (typeof value === "string") {
    const whole = WHOLE_SLOT.exec(value);
    if (whole) return evaluateExpression(whole[1]!, { data }) ?? null;
    return value.includes("{{") ? renderTemplate(value, { data }) ?? "" : value;
  }
  if (Array.isArray(value)) return value.map((item) => fill(item, data, depth + 1));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, data, depth + 1)]));
  return value;
}

/** What a block event's templates may read: its own fields, then `row`, `params` and the view's `state`. */
function eventScope(view: BlackboardView, payload: unknown): Record<string, unknown> {
  const { row, ...rest } = isRecord(payload) ? payload : {};
  return { ...rest, row: isRecord(row) ? row : {}, params: rest, state: view.state ?? {} };
}

/**
 * The host op a node runs for an event, filled and checked: `undefined` when
 * the node's action for it is not a host op (or there is none), `null` when it
 * is one whose input does not pass.
 */
export function hostOpFor(view: BlackboardView, nodeId: string, event: string, payload: unknown): HostOp | null | undefined {
  const action = findNode(view.root, nodeId)?.actions?.[event];
  if (!action || !isHostOp(action.op)) return undefined;
  const parsed = HostOpSchema.safeParse({ op: action.op, input: fill(action.input ?? {}, eventScope(view, payload)) });
  return parsed.success ? parsed.data : null;
}

/** The owner edit that writes values into the view's saved state. */
export function stateSetOps(view: BlackboardView, values: StateValues): JsonPatchOp[] {
  if (!isRecord(view.state)) return [{ op: "add", path: "/state", value: { ...values } }];
  const changed = Object.entries(values).filter(([key, value]) => !Object.hasOwn(view.state!, key) || view.state![key] !== value);
  return changed.map(([key, value]) => ({ op: "add", path: `/state/${key}`, value }));
}
