/**
 * WS-10's Research tab on Web Studio (Figma 38.7), called once from components/studio/studio-registrations.ts.
 * Web Studio tabs are window-manager windows without a rename API yet, so the tab keeps "Research".
 */
import { createFixtureResearchClient, registerResearchStudio, researchFixtureAvailable } from "@matrix-os/ui/office-research";
import type { StudioHost } from "@matrix-os/ui/studio";

export function registerOfficeResearchStudio(
  host: StudioHost,
  options: { flags?: string; dev?: boolean } = { flags: process.env.NEXT_PUBLIC_MATRIX_FLAGS, dev: process.env.NODE_ENV !== "production" },
): () => void {
  // swarm-stub: brain.ask from WS-7 (t1j1) replaces the fixture client and its availability check:
  // `{ available, ask: (request) => brainClient.ask(request) }` with the Web Brain client.
  const client = createFixtureResearchClient({ available: researchFixtureAvailable(options.flags, options.dev === true) });
  return registerResearchStudio(host, { client });
}
