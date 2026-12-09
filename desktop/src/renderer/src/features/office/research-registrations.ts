/**
 * WS-10's Research tab on Electron Desktop (Figma 38.7), called once from features/studio-registrations.ts.
 */
import { createFixtureResearchClient, registerResearchStudio, researchFixtureAvailable } from "@matrix-os/ui/office-research";
import type { StudioHost } from "@matrix-os/ui/studio";

const env = import.meta.env as Record<string, unknown>;

export function registerOfficeResearchStudio(
  host: StudioHost,
  options: { flags?: string; dev?: boolean } = { flags: env.VITE_MATRIX_FLAGS as string | undefined, dev: env.DEV === true },
): () => void {
  // swarm-stub: brain.ask from WS-7 (t1j1) replaces the fixture client and its availability check:
  // `{ available, ask: (request) => brainClient.ask(request) }` with the Electron Brain client.
  const client = createFixtureResearchClient({ available: researchFixtureAvailable(options.flags, options.dev === true) });
  return registerResearchStudio(host, {
    client,
    renameTab: (tabId, title) => {
      void import("../../stores/tabs").then(
        ({ useTabs }) => useTabs.getState().renameTab(tabId, title),
        (error: unknown) => console.warn("[research] tab rename failed", error instanceof Error ? error.name : "UnknownError"),
      );
    },
  });
}
