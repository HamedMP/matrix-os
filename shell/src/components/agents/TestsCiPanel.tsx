"use client";

import { TestsCiTab } from "@matrix-os/ui/agents";
import type { RightPanelContext } from "@matrix-os/ui/studio";
import { webAgentsInbox } from "./shared";

/** This page's gateway; WS-3's computers store maps `context.computerId` once it lands. */
const client = () => webAgentsInbox.store().clientFor("this");

/** Tests & CI right-panel tab (83.8) on Web Desktop / Web Canvas. */
export function TestsCiPanel({ context }: { context: RightPanelContext }) {
  return <TestsCiTab context={context} client={client} />;
}
