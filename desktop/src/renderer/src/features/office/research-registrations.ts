/**
 * WS-10's Research tab on Electron Desktop (Figma 38.7), called once from features/studio-registrations.ts.
 */
import { parseMatrixFlagsList, productionSafeFlagOverrides } from "@matrix-os/contracts/studio";
import { createFixtureResearchClient, registerResearchStudio, researchFixtureAvailable, RESEARCH_FIGMA_PRESENTATION } from "@matrix-os/ui/office-research";
import { createRegistryFlagLookup, type RegistryFlagLookup, type StudioHost } from "@matrix-os/ui/studio";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

const env = import.meta.env as Record<string, unknown>;

type FlagLookup = Pick<RegistryFlagLookup, "isFlagOn" | "subscribe" | "version">;

export function registerOfficeResearchStudio(
  host: StudioHost,
  options: { flags?: string; dev?: boolean; flagLookup?: FlagLookup } = { flags: env.VITE_MATRIX_FLAGS as string | undefined, dev: env.DEV === true },
): () => void {
  const available = researchFixtureAvailable(options.flags, options.dev === true);
  if (!available) return () => undefined;
  // Research's own PostHog lookup (same source and MATRIX_FLAGS rules as the Studio registry's), so the
  // tab and ⌘K follow the whole flag chain; disposed with the registration.
  const owned = options.flagLookup
    ? null
    : createRegistryFlagLookup(createDesktopFeatureFlagSource(), productionSafeFlagOverrides(parseMatrixFlagsList(options.flags), options.dev === true));
  // swarm-stub: brain.ask from WS-7 (t1j1). Replace the fixture client with the Electron Brain client
  // (`Pick<BrainClient, "ask" | "askSources">`), `available` with WS-7's availability, and drop `presentation`.
  const remove = registerResearchStudio(host, {
    client: createFixtureResearchClient(),
    available,
    presentation: RESEARCH_FIGMA_PRESENTATION,
    flagLookup: options.flagLookup ?? owned ?? undefined,
    renameTab: (tabId, title) => {
      void import("../../stores/tabs").then(
        ({ useTabs }) => useTabs.getState().renameTab(tabId, title),
        (error: unknown) => console.warn("[research] tab rename failed", error instanceof Error ? error.name : "UnknownError"),
      );
    },
  });
  return () => { remove(); owned?.dispose(); };
}
