import type { BlockDefinition } from "./manifest.js";
import { layoutGrid, layoutPage, layoutSplit, layoutStack } from "./layout/layouts.js";
import { layoutTabs } from "./layout/tabs.js";
import { stat, statTrend } from "./data/stats.js";
import { feed, list, table } from "./data/collections.js";
import { badge, empty, keyvalue, skeleton, textBlock } from "./data/basics.js";

/** Every built-in block. A fixed set, so the registry below never grows at runtime. */
export const BUILT_IN_BLOCKS: ReadonlyArray<BlockDefinition<any>> = Object.freeze([
  layoutStack, layoutGrid, layoutSplit, layoutTabs, layoutPage,
  stat, statTrend, list, table, feed, keyvalue, empty, skeleton, textBlock, badge,
]);

export const blockRegistry: ReadonlyMap<string, BlockDefinition<any>> = new Map(
  BUILT_IN_BLOCKS.map((block) => [block.manifest.type, block]),
);

/** Built-in types, for `checkViewStructure({ knownTypes })` in `@matrix-os/contracts/blackboard`. */
export function knownBlockTypes(): ReadonlySet<string> {
  return new Set(blockRegistry.keys());
}
