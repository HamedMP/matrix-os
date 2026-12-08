import type { MatrixClient } from "@matrix-os/client";
import { XP_CLASSIC_VIEW_ID } from "@matrix-os/contracts/view-registry";
import type { XpLayout } from "./model";
import type { XpLayoutStore } from "./useXpLayout";
import type { XpTerminalList } from "./XpClassicView";

/** XP Classic's data through the public SDK only (spec 2773 L1): terminals and its own views.state slot. */
export function xpClassicSourcesFor(client: MatrixClient): { loadTerminals(): Promise<XpTerminalList>; layoutStore: XpLayoutStore } {
  return {
    loadTerminals: async () => {
      const list = await client.terminal.tabs.list({});
      return { workspaces: list.workspaces.map((workspace) => ({
        id: workspace.id,
        scope: workspace.scope === "main" ? "main" : workspace.projectId ?? "project",
        tabs: workspace.tabs.map((tab) => ({ id: tab.ref.tabId, name: tab.name, status: tab.status })),
      })) };
    },
    layoutStore: {
      get: async () => {
        const slot = await client.views.state.get({ view: XP_CLASSIC_VIEW_ID });
        return { revision: slot.revision, document: slot.document };
      },
      patch: async (baseRevision: number, document: XpLayout) =>
        (await client.views.state.patch({ view: XP_CLASSIC_VIEW_ID, baseRevision, document: document as never })).revision,
    },
  };
}
