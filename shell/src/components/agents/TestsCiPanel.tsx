"use client";

import { TestsCiTab } from "@matrix-os/ui/agents";
import type { RightPanelContext } from "@matrix-os/ui/studio";
import { currentDocumentSlot } from "@/lib/agent-terminal-open";
import { webAgentsInbox } from "./shared";

/** This page's computer, by its inventory slot (D63). */
const client = () => webAgentsInbox.store().clientFor(currentDocumentSlot());

/** Tests & CI right-panel tab (83.8) on Web Desktop / Web Canvas. */
export function TestsCiPanel({ context }: { context: RightPanelContext }) {
  return <TestsCiTab context={context} client={client} />;
}
