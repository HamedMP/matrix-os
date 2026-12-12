import { z } from "zod/v4";
import { RabbitIdSchema } from "#rabbits/ids";

/** R.8 edge kinds. hands_off_to and reports_to must stay acyclic. */
export const RABBIT_RELATIONSHIP_KINDS = ["works_with", "hands_off_to", "reviews", "reports_to"] as const;
export const RabbitRelationshipKindSchema = z.enum(RABBIT_RELATIONSHIP_KINDS);
export type RabbitRelationshipKind = z.infer<typeof RabbitRelationshipKindSchema>;
export const ACYCLIC_KINDS: ReadonlySet<RabbitRelationshipKind> = new Set(["hands_off_to", "reports_to"]);

/** A node is a rabbit or a person. */
export const RabbitGraphRefSchema = z.union([
  z.object({ kind: z.literal("rabbit"), ref: RabbitIdSchema }).strict(),
  z.object({ kind: z.literal("person"), ref: z.string().trim().min(1).max(80) }).strict(),
]);
export type RabbitGraphRef = z.infer<typeof RabbitGraphRefSchema>;

export const RabbitRelationshipIdSchema = z.string().regex(/^rel_[a-z0-9]{16,40}$/);
export const RabbitRelationshipSchema = z.object({
  relationshipId: RabbitRelationshipIdSchema,
  from: RabbitGraphRefSchema,
  to: RabbitGraphRefSchema,
  kind: RabbitRelationshipKindSchema,
  createdAt: z.iso.datetime({ offset: true }),
}).strict();
export type RabbitRelationship = z.infer<typeof RabbitRelationshipSchema>;
export const RabbitRelationshipListResponseSchema = z.object({ relationships: z.array(RabbitRelationshipSchema).max(400) }).strict();
export const RabbitRelationshipCreateRequestSchema = z.object({
  from: RabbitGraphRefSchema, to: RabbitGraphRefSchema, kind: RabbitRelationshipKindSchema,
}).strict().refine((value) => value.from.kind !== value.to.kind || value.from.ref !== value.to.ref, { message: "An edge needs two different nodes" });
export const RABBIT_RELATIONSHIP_CAP = 400;

const key = (ref: RabbitGraphRef) => `${ref.kind}:${ref.ref}`;

/**
 * Would adding from → to (of `kind`) close a cycle among edges of the same
 * kind? Only hands_off_to and reports_to are checked (FR-22).
 */
export function wouldCreateCycle(edges: ReadonlyArray<Pick<RabbitRelationship, "from" | "to" | "kind">>, edge: Pick<RabbitRelationship, "from" | "to" | "kind">): boolean {
  if (!ACYCLIC_KINDS.has(edge.kind)) return false;
  const next = new Map<string, string[]>();
  for (const existing of edges) {
    if (existing.kind !== edge.kind) continue;
    const list = next.get(key(existing.from)) ?? [];
    list.push(key(existing.to));
    next.set(key(existing.from), list);
  }
  // A path to → … → from plus the new from → to is a cycle.
  const target = key(edge.from);
  const seen = new Set<string>();
  const stack = [key(edge.to)];
  while (stack.length) {
    const node = stack.pop()!;
    if (node === target) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    stack.push(...(next.get(node) ?? []));
  }
  return false;
}
