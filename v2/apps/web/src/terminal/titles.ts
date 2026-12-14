import type { TerminalFacts } from "@mos/contracts";

import { factsFor, paneName } from "./facts";
import type { Pane, Workspace } from "./store";

export const paneTitle = (pane: Pane | undefined, facts?: readonly TerminalFacts[]) =>
  paneName(pane, pane && facts ? factsFor(facts, pane.sessionId) : undefined);

export const selectedTerminalTitle = (workspace: Workspace | undefined, facts?: readonly TerminalFacts[]) => {
  const tab = workspace?.tabs.find((entry) => entry.id === workspace.selected);
  return tab && workspace ? paneTitle(workspace.panes[tab.focused], facts) : undefined;
};
