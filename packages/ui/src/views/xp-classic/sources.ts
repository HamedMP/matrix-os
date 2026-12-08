import type { MatrixClient } from "@matrix-os/client";
import { WIN11_VIEW_ID, XP_CLASSIC_VIEW_ID } from "@matrix-os/contracts/view-registry";
import type { XpLayout } from "./model";
import type { XpLayoutStore } from "./useXpLayout";
import type { XpTerminalList } from "./XpClassicView";

export interface WindowedViewSources { loadTerminals(): Promise<XpTerminalList>; layoutStore: XpLayoutStore }

/**
 * A windowed skin's data through the public SDK only (spec 2773 L1): the
 * terminals on this computer and the view's own views.state slot.
 */
export function windowedViewSourcesFor(client: MatrixClient, viewId: typeof XP_CLASSIC_VIEW_ID | typeof WIN11_VIEW_ID): WindowedViewSources {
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
        const slot = await client.views.state.get({ view: viewId });
        return { revision: slot.revision, document: slot.document };
      },
      patch: async (baseRevision: number, document: XpLayout) =>
        (await client.views.state.patch({ view: viewId, baseRevision, document: document as never })).revision,
    },
  };
}

/** XP Classic's sources: its own slot is view:matrix.xp-classic. */
export const xpClassicSourcesFor = (client: MatrixClient) => windowedViewSourcesFor(client, XP_CLASSIC_VIEW_ID);
/** Win11's sources: its own slot is view:matrix.win11. */
export const win11SourcesFor = (client: MatrixClient) => windowedViewSourcesFor(client, WIN11_VIEW_ID);
