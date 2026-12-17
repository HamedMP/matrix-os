import { z } from "zod/v4";
import { BrainNotePathSchema } from "./vault.js";

export const BRAIN_GRAPH_MAX_NODES = 2_000;
export const BRAIN_GRAPH_MAX_EDGES = 8_000;

/** Node types, coloured by Studio tokens. Mail and chats join when their producers land. */
export const BrainGraphNodeTypeSchema = z.enum(["note", "person", "project", "daily"]);
export type BrainGraphNodeType = z.infer<typeof BrainGraphNodeTypeSchema>;

export const BrainGraphQuerySchema = z.object({
  focus: BrainNotePathSchema.optional(),
  depth: z.coerce.number().int().min(1).max(3).default(2),
  types: z.string().max(100).optional()
    .transform((value) => (value ? value.split(",").filter(Boolean) : undefined))
    .pipe(z.array(BrainGraphNodeTypeSchema).max(4).optional()),
  orphans: z.enum(["true", "false"]).default("true").transform((value) => value === "true"),
});

export const BrainGraphNodeSchema = z.object({
  id: z.string(),
  path: BrainNotePathSchema,
  title: z.string(),
  type: BrainGraphNodeTypeSchema,
  /** Links in and out, counted over the whole vault (not only the returned edges). */
  linkCount: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
export type BrainGraphNode = z.infer<typeof BrainGraphNodeSchema>;

export const BrainGraphSchema = z.object({
  nodes: z.array(BrainGraphNodeSchema).max(BRAIN_GRAPH_MAX_NODES),
  edges: z.array(z.object({ source: z.string(), target: z.string() })).max(BRAIN_GRAPH_MAX_EDGES),
  /** Nodes matching the filters that were left out by the caps. */
  hiddenCount: z.number().int().nonnegative(),
  /** Per-type counts over the whole vault, for the filter chips. */
  typeCounts: z.record(BrainGraphNodeTypeSchema, z.number().int().nonnegative()),
  focus: z.string().nullable(),
  /** More links exist than the graph reads; some links (and neighbours) are not shown. */
  linksTruncated: z.boolean().optional(),
  /** Edges between the returned nodes that the 8,000-edge response cap left out. */
  hiddenEdgeCount: z.number().int().nonnegative().optional(),
});
export type BrainGraph = z.infer<typeof BrainGraphSchema>;
