/** Every built-in block manifest, server-safe: the gateway validator and the kernel read these, never block code. */
import type { BlockManifest } from "#blocks/manifest";

export type { BlockManifest } from "#blocks/manifest";
import { layoutGridManifest, layoutPageManifest, layoutSplitManifest, layoutStackManifest, layoutTabsManifest } from "#blocks/manifests/layout";
import { badgeManifest, emptyManifest, feedManifest, keyvalueManifest, listManifest, skeletonManifest, statManifest, statTrendManifest, tableManifest, textBlockManifest } from "#blocks/manifests/data";
import { chartAreaManifest, chartBarManifest, chartDonutManifest, chartLineManifest, chartRankManifest, chartSparkManifest } from "#blocks/manifests/chart";
import { chatMessageManifest, chatSuggestionsManifest, chatThreadManifest } from "#blocks/manifests/chat";
import { agentCardManifest, appTileManifest } from "#blocks/manifests/app";
import { buttonManifest, chipManifest, formManifest, inputTextManifest } from "#blocks/manifests/input";
import { avatarStackManifest, boardManifest, galleryManifest, listRichManifest, noteManifest, progressManifest } from "#blocks/manifests/records";
import { calendarMonthManifest, calendarWeekManifest, timelineManifest } from "#blocks/manifests/calendar";

export const BUILT_IN_MANIFESTS: ReadonlyArray<BlockManifest<unknown>> = Object.freeze([
  layoutStackManifest, layoutGridManifest, layoutSplitManifest, layoutTabsManifest, layoutPageManifest,
  statManifest, statTrendManifest, listManifest, tableManifest, feedManifest, keyvalueManifest, emptyManifest, skeletonManifest, textBlockManifest, badgeManifest,
  chartLineManifest, chartAreaManifest, chartBarManifest, chartDonutManifest, chartRankManifest, chartSparkManifest,
  chatMessageManifest, chatThreadManifest, chatSuggestionsManifest, agentCardManifest, appTileManifest,
  buttonManifest, chipManifest, inputTextManifest, formManifest,
  progressManifest, listRichManifest, timelineManifest, calendarWeekManifest, calendarMonthManifest, boardManifest, galleryManifest, noteManifest, avatarStackManifest,
] as ReadonlyArray<BlockManifest<unknown>>);

export const BUILT_IN_BLOCK_TYPES: ReadonlySet<string> = new Set(BUILT_IN_MANIFESTS.map((manifest) => manifest.type));
