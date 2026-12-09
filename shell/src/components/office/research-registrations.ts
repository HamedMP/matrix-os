/**
 * WS-10's Research tab on Web Studio (Figma 38.7), called once from components/studio/studio-registrations.ts.
 * Web Studio tabs are window-manager windows without a rename API yet, so the tab keeps "Research".
 */
import { parseMatrixFlagsList, productionSafeFlagOverrides } from "@matrix-os/contracts/studio";
import { createFixtureResearchClient, registerResearchStudio, researchFixtureAvailable, RESEARCH_FIGMA_PRESENTATION } from "@matrix-os/ui/office-research";
import { createRegistryFlagLookup, type RegistryFlagLookup, type StudioHost } from "@matrix-os/ui/studio";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";

type FlagLookup = Pick<RegistryFlagLookup, "isFlagOn" | "subscribe" | "version">;

export function registerOfficeResearchStudio(
  host: StudioHost,
  options: { flags?: string; dev?: boolean; flagLookup?: FlagLookup } = { flags: process.env.NEXT_PUBLIC_MATRIX_FLAGS, dev: process.env.NODE_ENV !== "production" },
): () => void {
  const available = researchFixtureAvailable(options.flags, options.dev === true);
  if (!available) return () => undefined;
  // Research's own PostHog lookup (same source and MATRIX_FLAGS rules as the Studio registry's), so the
  // tab and ⌘K follow the whole flag chain; disposed with the registration.
  const owned = options.flagLookup
    ? null
    : createRegistryFlagLookup(getShellFeatureFlagSource(), productionSafeFlagOverrides(parseMatrixFlagsList(options.flags), options.dev === true));
  // swarm-stub: brain.ask from WS-7 (t1j1). Replace the fixture client with the Web Brain client
  // (`Pick<BrainClient, "ask" | "askSources">`), `available` with WS-7's availability, and drop `presentation`.
  const remove = registerResearchStudio(host, {
    client: createFixtureResearchClient(),
    available,
    presentation: RESEARCH_FIGMA_PRESENTATION,
    flagLookup: options.flagLookup ?? owned ?? undefined,
  });
  return () => { remove(); owned?.dispose(); };
}
