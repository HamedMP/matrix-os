import { selectedTab, updateWorkspace } from "./store";

export const togglePopup = (key: string) =>
  updateWorkspace(key, (workspace) => {
    if (workspace.popup) return { ...workspace, popup: { ...workspace.popup, shown: !workspace.popup.shown } };
    const tab = selectedTab(workspace);
    if (!tab) return workspace;
    const id = "popup-" + crypto.randomUUID();
    const pane = { id, title: "", sessionId: null, cwd: workspace.panes[tab.focused]?.cwd ?? null };
    return { ...workspace, popup: { id, shown: true, zoomed: false }, panes: { ...workspace.panes, [id]: pane } };
  });

export const zoomPopup = (key: string) =>
  updateWorkspace(key, (workspace) => {
    const popup = workspace.popup;
    return popup ? { ...workspace, popup: { ...popup, zoomed: !popup.zoomed } } : workspace;
  });
