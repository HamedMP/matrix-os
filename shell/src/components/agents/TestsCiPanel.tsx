"use client";

import { StudioTestsCiPanel } from "@matrix-os/ui/agents";
import type { RightPanelContext } from "@matrix-os/ui/studio";
import { webAgentsInbox, webAgentsSource } from "./shared";

/** Tests & CI right-panel tab (83.8) on Web Desktop / Web Canvas. */
export function TestsCiPanel({ context }: { context: RightPanelContext }) {
  return <StudioTestsCiPanel context={context} inbox={webAgentsInbox} source={webAgentsSource} />;
}
