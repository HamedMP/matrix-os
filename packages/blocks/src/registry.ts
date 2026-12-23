import type { BlockDefinition } from "./manifest.js";
import { layoutGrid, layoutPage, layoutSplit, layoutStack } from "./layout/layouts.js";
import { layoutTabs } from "./layout/tabs.js";
import { stat, statTrend } from "./data/stats.js";
import { feed, list, table } from "./data/collections.js";
import { badge, empty, keyvalue, skeleton, textBlock } from "./data/basics.js";
import { chartArea, chartBar, chartLine, chartSpark } from "./chart/series.js";
import { chartDonut, chartRank } from "./chart/parts.js";
import { chatMessage, chatSuggestions, chatThread } from "./chat/chat.js";
import { agentCard, appTile } from "./app/cards.js";
import { button, chip, form, inputText } from "./input/inputs.js";
import { avatarStack, listRich, note, progress } from "./data/records.js";
import { board, gallery } from "./data/board.js";
import { timeline } from "./calendar/timeline.js";
import { calendarMonth, calendarWeek } from "./calendar/calendars.js";
import { chartHeatmap, chartScatter, chartStacked } from "./chart/grids.js";
import { chartBullet, chartFunnel, chartNumber, chartRing } from "./chart/targets.js";
import { color, date, inputArea, search, slider, stepper } from "./input/controls.js";
import { appFolder, appGrid, appShelf } from "./app/apps.js";
import { notificationList, toast } from "./app/notices.js";
import { navSegmented, navSpaces, navTabs } from "./nav/nav.js";
import { commandPalette } from "./nav/palette.js";
import { code, diff, terminal } from "./code/source.js";
import { filesTree, preview, worktreeList } from "./code/projects.js";
import { integrationCard, usageMeter } from "./system/system.js";
import { agentBoard, agentStatus, botCard, routineCard } from "./agent/agents.js";
import { agentChildren, agentTree, handoffCard, linksPanel, prCard } from "./work/agents.js";
import { chatCommand, decisionGate, runGraph, runLog } from "./work/runs.js";
import { computerList, computerTabs, pageTabs, statusBar } from "./work/computers.js";
import { appCard, reviewList, storeCategories, storeHero, versionHistory } from "./store/listings.js";
import { appPermissions, installStatus, integrationStatus, orgApps, roleBadge } from "./store/access.js";
import { layoutOrbit, layoutRail, layoutStage } from "./layout/spatial.js";
import { layoutDock, layoutFree, layoutSheet, layoutWindow } from "./layout/frames.js";
import { appLive, appWindow } from "./app/frame.js";
import { chatApproval, chatArtifact, chatAsk, chatThinking, chatTool } from "./chat/turns.js";
import { chatHeader, chatList } from "./chat/threads.js";
import { navRail } from "./nav/rail.js";
import { checkbox, radio, select, switchBlock } from "./input/choices.js";

/** Every built-in block. A fixed set, so the registry below never grows at runtime. */
export const BUILT_IN_BLOCKS: ReadonlyArray<BlockDefinition<any>> = Object.freeze([
  layoutStack, layoutGrid, layoutSplit, layoutTabs, layoutPage,
  stat, statTrend, list, table, feed, keyvalue, empty, skeleton, textBlock, badge,
  chartLine, chartArea, chartBar, chartDonut, chartRank, chartSpark,
  chatMessage, chatThread, chatSuggestions, agentCard, appTile,
  button, chip, inputText, form,
  progress, listRich, timeline, calendarWeek, calendarMonth, board, gallery, note, avatarStack,
  chartStacked, chartFunnel, chartHeatmap, chartRing, chartBullet, chartScatter, chartNumber,
  color, stepper, inputArea, search, slider, date,
  appShelf, appGrid, appFolder, navTabs, navSegmented, navSpaces, commandPalette, toast, notificationList,
  terminal, code, diff, filesTree, worktreeList, preview, integrationCard, usageMeter,
  agentBoard, agentStatus, botCard, routineCard,
  agentTree, agentChildren, prCard, linksPanel, runGraph, runLog, handoffCard,
  computerList, computerTabs, pageTabs, statusBar, chatCommand, decisionGate,
  storeHero, storeCategories, appCard, appPermissions, integrationStatus, versionHistory,
  reviewList, orgApps, roleBadge, installStatus,
  layoutOrbit, layoutRail, layoutStage,
  layoutFree, layoutDock, layoutWindow, layoutSheet, appWindow, appLive,
  chatHeader, chatTool, chatThinking, chatApproval, chatAsk, chatArtifact, chatList, navRail,
  switchBlock, select, checkbox, radio,
]);

export const blockRegistry: ReadonlyMap<string, BlockDefinition<any>> = new Map(
  BUILT_IN_BLOCKS.map((block) => [block.manifest.type, block]),
);

/** Built-in types, for `checkViewStructure({ knownTypes })` in `@matrix-os/contracts/blackboard`. */
export function knownBlockTypes(): ReadonlySet<string> {
  return new Set(blockRegistry.keys());
}
