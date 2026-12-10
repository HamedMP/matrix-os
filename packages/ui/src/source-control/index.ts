/** WS-5 (program D22) Studio Source control / Changes: Figma 3h.1 `3052:14429` and 83.7 `3246:204282`. */
export * from "./source-control-port.js";
export {
  SOURCE_CONTROL_COPY, SOURCE_CONTROL_STATUS_COLOR, SOURCE_CONTROL_STATUS_LABEL,
  branchLine, changeSummary, commitLabel, splitDiffRows, type SplitDiffRow,
} from "./source-control-model.js";
export { useSourceControl, type SourceControlView as SourceControlViewModel, type SourceControlDiffEntry } from "./use-source-control.js";
export { SourceControlView, type SourceControlViewProps } from "./SourceControlView.js";
export { SourceControlChangesPanel, type SourceControlChangesPanelProps } from "./SourceControlChangesPanel.js";
export { SourceControlSidebar } from "./SourceControlSidebar.js";
export { SourceControlDiffCard, SourceControlDiffToolbar, SourceControlFileDiff, type SourceControlDiffLayout } from "./SourceControlDiff.js";
export {
  registerSourceControlStudio, SOURCE_CONTROL_FLAG, SOURCE_CONTROL_RIGHT_PANEL_ID, SOURCE_CONTROL_TAB_PATH, SOURCE_DIFF_TAB_PATH,
  type CreateSourceControlPort, type SourceControlScope, type SourceControlHostOptions, type SourceControlProject,
} from "./register-source-control-studio.js";
export { createGatewaySourceControlPort, openFolderSourceControlPort, SourceControlPortError } from "./gateway-source-control-port.js";
export { useStudioPrFacts, setStudioPrFactsLoader, type StudioPrFactView, type StudioPrFactsLoader } from "./pr-facts.js";
