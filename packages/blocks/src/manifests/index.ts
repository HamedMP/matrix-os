/** Every built-in block manifest, server-safe: the gateway validator and the kernel read these, never block code. */
import type { BlockManifest } from "#blocks/manifest";

export type { BlockManifest } from "#blocks/manifest";
import { layoutGridManifest, layoutOrbitManifest, layoutPageManifest, layoutRailManifest, layoutSplitManifest, layoutStackManifest, layoutStageManifest, layoutTabsManifest } from "#blocks/manifests/layout";
import { agentChildrenManifest, agentTreeManifest, chatCommandManifest, computerListManifest, computerTabsManifest, decisionGateManifest, handoffCardManifest, linksPanelManifest, pageTabsManifest, prCardManifest, runGraphManifest, runLogManifest, statusBarManifest } from "#blocks/manifests/work";
import { appCardManifest, appPermissionsManifest, installStatusManifest, integrationStatusManifest, orgAppsManifest, reviewListManifest, roleBadgeManifest, storeCategoriesManifest, storeHeroManifest, versionHistoryManifest } from "#blocks/manifests/store";
import { badgeManifest, emptyManifest, feedManifest, keyvalueManifest, listManifest, skeletonManifest, statManifest, statTrendManifest, tableManifest, textBlockManifest } from "#blocks/manifests/data";
import { chartAreaManifest, chartBarManifest, chartDonutManifest, chartLineManifest, chartRankManifest, chartSparkManifest } from "#blocks/manifests/chart";
import { chatMessageManifest, chatSuggestionsManifest, chatThreadManifest } from "#blocks/manifests/chat";
import { agentCardManifest, appTileManifest } from "#blocks/manifests/app";
import { buttonManifest, chipManifest, colorManifest, dateManifest, formManifest, inputAreaManifest, inputTextManifest, searchManifest, sliderManifest, stepperManifest } from "#blocks/manifests/input";
import { appFolderManifest, appGridManifest, appShelfManifest, commandPaletteManifest, navSegmentedManifest, navSpacesManifest, navTabsManifest, notificationListManifest, toastManifest } from "#blocks/manifests/navigation";
import { codeManifest, diffManifest, filesTreeManifest, integrationCardManifest, previewManifest, terminalManifest, usageMeterManifest, worktreeListManifest } from "#blocks/manifests/code";
import { agentBoardManifest, agentStatusManifest, botCardManifest, routineCardManifest } from "#blocks/manifests/agents";
import { chartBulletManifest, chartFunnelManifest, chartHeatmapManifest, chartNumberManifest, chartRingManifest, chartScatterManifest, chartStackedManifest } from "#blocks/manifests/measures";
import { avatarStackManifest, boardManifest, galleryManifest, listRichManifest, noteManifest, progressManifest } from "#blocks/manifests/records";
import { calendarMonthManifest, calendarWeekManifest, timelineManifest } from "#blocks/manifests/calendar";
import { appLiveManifest, appWindowManifest, layoutDockManifest, layoutFreeManifest, layoutSheetManifest, layoutWindowManifest } from "#blocks/manifests/frames";
import { chatApprovalManifest, chatArtifactManifest, chatAskManifest, chatHeaderManifest, chatListManifest, chatThinkingManifest, chatToolManifest, navRailManifest } from "#blocks/manifests/chats";
import { checkboxManifest, radioManifest, selectManifest, switchManifest } from "#blocks/manifests/choices";

export const BUILT_IN_MANIFESTS: ReadonlyArray<BlockManifest<unknown>> = Object.freeze([
  layoutStackManifest, layoutGridManifest, layoutSplitManifest, layoutTabsManifest, layoutPageManifest,
  statManifest, statTrendManifest, listManifest, tableManifest, feedManifest, keyvalueManifest, emptyManifest, skeletonManifest, textBlockManifest, badgeManifest,
  chartLineManifest, chartAreaManifest, chartBarManifest, chartDonutManifest, chartRankManifest, chartSparkManifest,
  chatMessageManifest, chatThreadManifest, chatSuggestionsManifest, agentCardManifest, appTileManifest,
  buttonManifest, chipManifest, inputTextManifest, formManifest,
  progressManifest, listRichManifest, timelineManifest, calendarWeekManifest, calendarMonthManifest, boardManifest, galleryManifest, noteManifest, avatarStackManifest,
  chartStackedManifest, chartFunnelManifest, chartHeatmapManifest, chartRingManifest, chartBulletManifest, chartScatterManifest, chartNumberManifest,
  colorManifest, stepperManifest, inputAreaManifest, searchManifest, sliderManifest, dateManifest,
  appShelfManifest, appGridManifest, appFolderManifest, navTabsManifest, navSegmentedManifest, navSpacesManifest, commandPaletteManifest, toastManifest, notificationListManifest,
  terminalManifest, codeManifest, diffManifest, filesTreeManifest, worktreeListManifest, previewManifest, integrationCardManifest, usageMeterManifest,
  agentBoardManifest, agentStatusManifest, botCardManifest, routineCardManifest,
  agentTreeManifest, agentChildrenManifest, prCardManifest, linksPanelManifest, runGraphManifest, runLogManifest, handoffCardManifest,
  computerListManifest, computerTabsManifest, pageTabsManifest, statusBarManifest, chatCommandManifest, decisionGateManifest,
  storeHeroManifest, storeCategoriesManifest, appCardManifest, appPermissionsManifest, integrationStatusManifest, versionHistoryManifest,
  reviewListManifest, orgAppsManifest, roleBadgeManifest, installStatusManifest,
  layoutOrbitManifest, layoutRailManifest, layoutStageManifest,
  layoutFreeManifest, layoutDockManifest, layoutWindowManifest, layoutSheetManifest, appWindowManifest, appLiveManifest,
  chatHeaderManifest, chatToolManifest, chatThinkingManifest, chatApprovalManifest, chatAskManifest, chatArtifactManifest, chatListManifest, navRailManifest,
  switchManifest, selectManifest, checkboxManifest, radioManifest,
] as ReadonlyArray<BlockManifest<unknown>>);

export const BUILT_IN_BLOCK_TYPES: ReadonlySet<string> = new Set(BUILT_IN_MANIFESTS.map((manifest) => manifest.type));
