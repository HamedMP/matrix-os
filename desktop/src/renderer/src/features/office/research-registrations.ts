/**
 * WS-10's Research tab on Electron Desktop (Figma 38.7), called once from features/studio-registrations.ts.
 */
import { createFixtureResearchClient, registerResearchStudio, researchFixtureAvailable, RESEARCH_FIGMA_PRESENTATION } from "@matrix-os/ui/office-research";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";

const env = import.meta.env as Record<string, unknown>;

export function registerOfficeResearchStudio(
  host: StudioHost,
  options: { flags?: string; dev?: boolean } = { flags: env.VITE_MATRIX_FLAGS as string | undefined, dev: env.DEV === true },
): () => void {
  // swarm-stub: brain.ask from WS-7 (t1j1). Replace the fixture client with the Electron Brain client
  // (`Pick<BrainClient, "ask" | "askSources">`), `available` with WS-7's availability, and drop `presentation`.
  return registerResearchStudio(host, {
    client: createFixtureResearchClient(),
    available: researchFixtureAvailable(options.flags, options.dev === true),
    presentation: RESEARCH_FIGMA_PRESENTATION,
    useFlag: useDesktopFlagLookup,
    renameTab: (tabId, title) => {
      void import("../../stores/tabs").then(
        ({ useTabs }) => useTabs.getState().renameTab(tabId, title),
        (error: unknown) => console.warn("[research] tab rename failed", error instanceof Error ? error.name : "UnknownError"),
      );
    },
  });
}
