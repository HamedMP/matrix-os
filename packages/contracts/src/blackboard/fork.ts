/**
 * Forks of built-in blocks (spec 2797 → The change ladder, rung 4; Owner-made
 * blocks → "Forking a built-in"). A fork is an owner-made block whose
 * manifest keeps `forkedFrom: { type, version }`. The owner can switch every
 * use of the built-in to the fork in one change, undo it, and reset to the
 * Matrix default. When Matrix ships a newer version of the original, the
 * owner sees an offer to merge, never a silent overwrite.
 */
import { z } from "zod/v4";
import { BlockTypeSchema, NodeIdSchema } from "#blackboard/node";
import { ViewIdSchema } from "#blackboard/view";

export const FORK_LIMITS = Object.freeze({
  /** Nodes one switch may name when it is limited to the selected ones. */
  maxNodes: 50,
  /** Views one undo may name: every view a switch touched. */
  maxChanges: 200,
});

const MutationId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Revision = z.int().min(1).max(1_000_000_000);

/** `POST /forks`: fork a built-in block. */
export const ForkCreateRequestSchema = z.strictObject({ type: BlockTypeSchema });

/** `POST /forks/:slug/use` and `/reset`: every node of the type, or only these. */
export const ForkSwitchRequestSchema = z.strictObject({
  mutationId: MutationId,
  nodes: z.array(z.strictObject({ viewId: ViewIdSchema, nodeId: NodeIdSchema })).min(1).max(FORK_LIMITS.maxNodes).optional(),
  /** Revisions the owner saw; a view that moved on fails the whole switch. */
  baseRevisions: z.record(ViewIdSchema, Revision).refine((value) => Object.keys(value).length <= FORK_LIMITS.maxChanges, "Too many views").optional(),
});
export type ForkSwitchRequest = z.infer<typeof ForkSwitchRequestSchema>;

/** One view a switch changed, at the revision it wrote. */
export const ForkChangeSchema = z.strictObject({ viewId: ViewIdSchema, revision: Revision });
export type ForkChange = z.infer<typeof ForkChangeSchema>;

/** `POST /forks/undo`: undoes exactly the revisions a switch wrote, all or none. */
export const ForkUndoRequestSchema = z.strictObject({
  mutationId: MutationId,
  changes: z.array(ForkChangeSchema).min(1).max(FORK_LIMITS.maxChanges),
});

/** `POST /forks/:slug/keep`: the owner keeps their version and dismisses this update. */
export const ForkKeepRequestSchema = z.strictObject({ version: z.int().min(1).max(10_000) });

/** What the shell reads to draw fork entries and status labels. */
export interface ForkInfo {
  /** The fork, `owner.<slug>`. */
  type: string;
  /** Its name, from the manifest's a11y label. */
  name: string;
  forkedFrom: { type: string; version: number };
  /** Matrix's current version of the original. */
  latest: number;
  /** Set while a newer original waits for the owner to merge or keep their version. */
  offer: { from: number; to: number } | null;
}

/** The menu's name for a built-in: `chart.line` → "Chart line". */
export function builtInLabel(type: string): string {
  const words = type.split(".").join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
