import { useEffect, useState } from "react";
import type { InboxTarget } from "@matrix-os/contracts/agents-orchestration";
import { AgentsPage } from "./AgentsPage.js";
import { createAgentsFixtureStore } from "./agents-fixture.js";
import type { AgentsInboxStore } from "./inbox-store.js";

function describe(target: InboxTarget): string {
  if (target.kind === "terminal" || target.kind === "approval") return `terminal ${target.tabId}`;
  return target.kind;
}

/**
 * Gallery frame for Figma 3c.1 Running and 3c.3 Activity: the real Agents page over an in-memory
 * gateway with Figma's agents on three computers. Open, dismiss, snooze, mark read, stop and the
 * session menu all change the fixture, so every control can be tried without live agents.
 */
export function AgentsGallery() {
  const [store, setStore] = useState<AgentsInboxStore | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => {
    const next = createAgentsFixtureStore();
    setStore(next);
    return () => next.stop();
  }, []);
  return <section id="agents-gallery" className="st-gallery-board" aria-label="Agents preview">
    <h3>Agents · Running and Activity</h3>
    <p>3039:4549 · 3039:5283 · fixture computers Main computer, This Mac, build-server.{opened ? ` Last opened: ${opened}.` : ""}</p>
    <div data-agents-gallery-frame style={{ height: 838, border: "1px solid var(--studio-border-default)", borderRadius: 10, overflow: "hidden" }}>
      {store ? <AgentsPage store={store} device="gallery" computerCount={3}
        onOpen={(target, context) => setOpened(`${describe(target)} on ${context.computerId}`)} /> : null}
    </div>
  </section>;
}
