import { useState, type ReactNode } from "react";
import { BrowserRunsSurface, useBrowserRunsCount } from "../browser-runs/index.js";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { useLiveRefresh } from "../browser-runs/use-live-refresh.js";
import type { InboxOpenHandler } from "./inbox-actions.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { runningInventory } from "./inbox-model.js";
import { useAgentsInbox } from "./use-agents-inbox.js";
import { RunningSwarmCaption } from "./RunningSwarmCaption.js";

const kinds = ["All", "Terminals", "Chats", "Browsers"] as const;
type RunKind = typeof kinds[number];

export function RunningSources({ scope, store, onOpen, children }: {
  scope: string | null;
  store: AgentsInboxStore;
  children: ReactNode;
  onOpen: InboxOpenHandler;
}) {
  const [kind, setKind] = useState<RunKind>("All");
  const inventory = useAgentsInbox(store);
  const computers = scope ? inventory.filter(computer => computer.computerId === scope) : inventory;
  const computerId = scope ?? undefined;
  const browser = useBrowserRunsCount({ computerId });
  const terminals = runningInventory(computers);
  const key = JSON.stringify(computers.map(computer => computer.computerId));
  const chats = useSectionResource(signal => Promise.all(computers.map(async computer => {
    const read = store.clientFor(computer.computerId)?.chatRuns;
    try {
      return { slot: computer.computerId, result: read ? await read(signal) : null };
    } catch (error) {
      if (signal.aborted) throw error;
      return { slot: computer.computerId, result: null };
    }
  })), key);
  useLiveRefresh(chats.status !== "loading", chats.reload, 30_000);
  const names = new Map(computers.map(computer => [computer.computerId, computer.name]));
  const current = chats.data?.filter(row => names.has(row.slot)) ?? [];
  const chatCount = chats.data && computers.length > 0 && current.length === computers.length && current.every(row => row.result && !row.result.truncated)
    ? current.reduce((sum, row) => sum + row.result!.chats.length, 0) : null;
  const browserCount = browser.ready ? browser.active : null;
  const swarmParent = kind === "Browsers" ? browser.swarmParent : undefined;
  const swarmSlot = swarmParent?.computerId.replace(/^computer:/, "");
  const readSwarm = swarmSlot && names.has(swarmSlot) ? store.clientFor(swarmSlot)?.nodes.children : undefined;
  const counts = { Terminals: terminals.count, Chats: chatCount, Browsers: browserCount,
    All: terminals.count !== null && chatCount !== null && browserCount !== null ? terminals.count + chatCount + browserCount : null };
  return <>
    <div className="agents-running-sources">
      <h2>Running</h2>
      <div role="group" aria-label="Running filters">
        {kinds.map(label => <Button key={label} tone="studio" size="sm" variant="ghost" aria-pressed={kind === label} onClick={() => setKind(label)}>
          <Pill tone={kind === label ? "brand" : "neutral"}>{label}{counts[label] !== null && ` ${counts[label]}`}</Pill>
        </Button>)}
      </div>
      {swarmParent && readSwarm && <RunningSwarmCaption key={JSON.stringify([swarmSlot, swarmParent.nodeId, swarmParent.parentNodeId])}
        read={readSwarm} nodeId={swarmParent.nodeId} parentNodeId={swarmParent.parentNodeId} />}
    </div>
    {(kind === "Terminals" || (kind === "All" && (terminals.count !== 0 || (chatCount === 0 && browserCount === 0)))) && children}
    {(kind === "All" || kind === "Chats") && <div className="agents-running-chat-list">
      {current.map(({ slot, result }) => result ? <div key={slot}>
        {result.chats.map(chat => <Button key={chat.id} tone="studio" variant="ghost" className="agents-running-chat"
          onClick={() => onOpen({ kind: "chat", chatId: chat.id }, { computerId: slot })}>
          <strong>{chat.title}</strong><span>{names.get(slot)}</span><Pill tone={chat.needsYou ? "needs-you" : "working"}>{chat.needsYou ? "Needs you" : "Working"}</Pill>
        </Button>)}
        {result.truncated && <p role="status">Showing recent chats on {names.get(slot)}.</p>}
      </div> : <p key={slot} role="status">Chats unavailable on {names.get(slot)} <Button tone="studio" variant="ghost" size="sm" onClick={chats.reload}>Retry</Button></p>)}
      {kind === "Chats" && (!chats.data ? <p role="status">Loading running chats…</p> : chatCount === 0 ? <p role="status">No chats running</p> : !computers.length ? <p role="status">No computer connected</p> : null)}
    </div>}
    {(kind === "Browsers" || (kind === "All" && browserCount !== 0)) &&
      <div className="agents-running-browsers"><BrowserRunsSurface key={computerId} embedded computerId={computerId} activeOnly /></div>}
  </>;
}
