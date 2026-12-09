import { useState, type ReactNode } from "react";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import { BrowserRunsSurface, useBrowserRunsCount } from "../browser-runs/index.js";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { useLiveRefresh } from "../browser-runs/use-live-refresh.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { runningInventory } from "./inbox-model.js";
import { useAgentsInbox } from "./use-agents-inbox.js";

const kinds = ["All", "Terminals", "Chats", "Browsers"] as const;
type RunKind = typeof kinds[number];

export function RunningSources({ scope, store, children }: {
  scope: string | null;
  store: AgentsInboxStore;
  children: ReactNode;
}) {
  const [kind, setKind] = useState<RunKind>("All");
  const inventory = useAgentsInbox(store);
  const computers = scope ? inventory.filter(computer => computer.computerId === scope) : inventory;
  const computerId = scope ? studioComputerIdForSlot(scope) : undefined;
  const browser = useBrowserRunsCount(computerId);
  const terminals = runningInventory(computers);
  const key = JSON.stringify(computers.map(computer => computer.computerId));
  const chats = useSectionResource(signal => Promise.all(computers.map(async computer => {
    const read = store.clientFor(computer.computerId)?.chatRuns;
    try {
      return { computer, result: read ? await read(signal) : null };
    } catch (error) {
      if (signal.aborted) throw error;
      return { computer, result: null };
    }
  })), key);
  useLiveRefresh(chats.status !== "loading", chats.reload, 30_000);
  const current = chats.data?.filter(row => computers.some(c => c.computerId === row.computer.computerId)) ?? [];
  const chatCount = chats.data && computers.length && current.length === computers.length && current.every(row => row.result && !row.result.truncated)
    ? current.reduce((sum, row) => sum + row.result!.chats.length, 0) : null;
  const browserCount = browser.ready ? browser.active : null;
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
    </div>
    {(kind === "Terminals" || (kind === "All" && (terminals.count !== 0 || (chatCount === 0 && browserCount === 0)))) && children}
    {(kind === "All" || kind === "Chats") && <div className="agents-running-chat-list">
      {current.map(({ computer, result }) => result ? <div key={computer.computerId}>
        {result.chats.map(chat => <div key={chat.id} className="agents-running-chat"><strong>{chat.title}</strong><span>{computer.name}</span></div>)}
        {result.truncated && <p role="status">Showing recent chats on {computer.name}.</p>}
      </div> : <p key={computer.computerId} role="status">Chats unavailable on {computer.name} <Button tone="studio" variant="ghost" size="sm" onClick={chats.reload}>Retry</Button></p>)}
      {kind === "Chats" && (!chats.data ? <p role="status">Loading running chats…</p> : chatCount === 0 ? <p role="status">No chats running</p> : null)}
    </div>}
    {(kind === "Browsers" || (kind === "All" && browserCount !== 0)) &&
      <div className="agents-running-browsers"><BrowserRunsSurface key={computerId} embedded computerId={computerId} /></div>}
  </>;
}
