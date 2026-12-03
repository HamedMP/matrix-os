// The layout Herdr keeps on an ssh machine, as the Terminal window sees it
// (spec 2720): validated and bounded, never the raw document.
import { z } from "zod/v4";
import { HC_TERMINAL_LIST_MAX } from "@matrix-os/herdr-core-client/terminal";
import { LocalMachineNameSchema, LocalTerminalAddressSchema } from "./local-terminal-names";

export const HERDR_DOC_MAX_BYTES = 1024 * 1024;
export const HERDR_SPACES_MAX = 64;
/** Across all spaces of one document. */
export const HERDR_TABS_MAX = 256;
export const HERDR_PANES_MAX = 16;
/** Nodes from a tab's root down to a pane, both counted. */
export const HERDR_DEPTH_MAX = 16;
export const HERDR_NAME_MAX = 64;
export const HERDR_WEIGHT_MAX = 1_000_000;

/** Spaces `sp…`, tabs and their roots `t…`, panes `p…`, nested containers `s…`. */
export const HERDR_ID_PATTERN = /^(sp|t|p|s)[0-9a-f]{32}$/;
export const HerdrIdSchema = z.string().regex(HERDR_ID_PATTERN);
export const HerdrWeightSchema = z.number().positive().max(HERDR_WEIGHT_MAX);
const HerdrNameSchema = z.string().max(HERDR_NAME_MAX).regex(/^[^\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]*$/);

export type HerdrNode =
  | { type: "pane"; id: string; terminal: string; weight: number }
  | { type: "row" | "column"; id: string; weight: number; children: HerdrNode[] };

const HerdrPaneSchema = z.strictObject({
  type: z.literal("pane"), id: HerdrIdSchema, terminal: LocalTerminalAddressSchema, weight: HerdrWeightSchema,
});
/** One schema per level, so validating a node can never recurse past the depth limit. */
function nodeSchema(depth: number): z.ZodType<HerdrNode> {
  if (depth === 1) return HerdrPaneSchema;
  return z.union([HerdrPaneSchema, z.strictObject({
    type: z.enum(["row", "column"]), id: HerdrIdSchema, weight: HerdrWeightSchema,
    children: z.array(nodeSchema(depth - 1)).min(1).max(HERDR_PANES_MAX),
  })]);
}
export const HerdrNodeSchema = nodeSchema(HERDR_DEPTH_MAX);

export const HerdrTabSchema = z.strictObject({
  id: HerdrIdSchema,
  name: HerdrNameSchema,
  /** Its layout could not be read in full: `root` is null and `terminals` lists what was readable. */
  readOnly: z.boolean(),
  root: HerdrNodeSchema.nullable(),
  terminals: z.array(LocalTerminalAddressSchema).max(HC_TERMINAL_LIST_MAX),
}).refine((tab) => tab.readOnly === (tab.root === null) && (tab.readOnly || tab.terminals.length <= HERDR_PANES_MAX));
export type HerdrTab = z.infer<typeof HerdrTabSchema>;

export const HerdrSpaceSchema = z.strictObject({
  id: HerdrIdSchema, name: HerdrNameSchema, tabs: z.array(HerdrTabSchema).max(HERDR_TABS_MAX),
});
export type HerdrSpace = z.infer<typeof HerdrSpaceSchema>;

export const HerdrLayoutSchema = z.strictObject({
  machine: LocalMachineNameSchema,
  state: z.enum(["ready", "none", "unsupported", "offline"]),
  version: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  spaces: z.array(HerdrSpaceSchema).max(HERDR_SPACES_MAX)
    .refine((spaces) => spaces.reduce((total, space) => total + space.tabs.length, 0) <= HERDR_TABS_MAX),
});
export type HerdrLayout = z.infer<typeof HerdrLayoutSchema>;
