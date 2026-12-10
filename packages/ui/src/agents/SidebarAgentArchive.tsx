import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Archive } from "lucide-react";
import { spawnedNodeId, type AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { Button } from "../Button.js";
import { registerSidebarRowMenu, type RowMenuContext } from "../studio/registry/registries.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import type { AgentsClient } from "./agents-client.js";
import type { AgentsInboxStore } from "./inbox-store.js";

type Store = Pick<AgentsInboxStore, "clientFor" | "getSnapshot" | "subscribe">;
type Selection = { node: AgentNode; client: AgentsClient };
const EMPTY: Readonly<Record<string, AgentNode>> = {};
const isRunning = (node: AgentNode) => node.state === "live" || node.state === "starting";

export function SidebarAgentArchive({ store, rowComputerId, runtimeSlot }: {
  store: Store; rowComputerId: string; runtimeSlot: string;
}) {
  const readNodes = () => {
    const computer = store.getSnapshot().find(row => row.computerId === runtimeSlot);
    return computer?.nodesStatus === "ready" ? computer.nodes : EMPTY;
  };
  const nodes = useSyncExternalStore(store.subscribe, readNodes, () => EMPTY);
  const byTab = useMemo(() => {
    const index = new Map<string, AgentNode[]>();
    for (const node of Object.values(nodes)) {
      if (node.archived || node.state === "removed") continue;
      const key = `${node.workspaceId}:${node.tabId}`;
      const entries = index.get(key);
      if (entries) entries.push(node);
      else index.set(key, [node]);
    }
    return index;
  }, [nodes]);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    const matched = ({ computerId, id, incarnation }: RowMenuContext) => {
      if (computerId !== rowComputerId || !incarnation) return;
      return byTab.get(id)?.find(node => spawnedNodeId(node.computerId, node, incarnation) === node.id);
    };
    return registerSidebarRowMenu({
      id: "agents.session.archive", rowKinds: ["session"], group: "destructive", order: 20,
      flag: "studio_v2_agents", label: "Archive", icon: Archive, destructive: false,
      when: ctx => Boolean(matched(ctx) && store.clientFor(runtimeSlot)),
      run: ctx => {
        const node = matched(ctx);
        const client = store.clientFor(runtimeSlot);
        if (node && client) { setError(""); setSelected({ node, client }); }
      },
    });
  }, [byTab, rowComputerId, runtimeSlot, store]);

  async function archive() {
    if (!selected || submitting.current) return;
    const current = readNodes()[selected.node.id];
    if (!current || current.archived || current.state === "removed" || isRunning(current) !== isRunning(selected.node)
      || selected.client !== store.clientFor(runtimeSlot)) {
      setError("This session changed. Close this dialog and select the session again.");
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      await selected.client.sessions.archive(current.id, isRunning(current));
      setSelected(null);
    } catch (failure: unknown) {
      console.warn("[agents] sidebar archive failed:", failure instanceof Error ? failure.name : "unknown");
      setError("Couldn’t archive this session. Try again.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (!selected) return null;
  const running = isRunning(selected.node);
  const action = running ? "Stop and archive" : "Archive";
  const close = () => { if (!submitting.current) setSelected(null); };
  return <div className="ph-no-capture"><StudioDialog open onClose={close} title={`${action} ${selected.node.name}?`}
    description={running ? "Stopping ends this terminal. Its worktree and session history stay." : "You can restore this session from Session history."}
    footer={<><Button tone="studio" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
      <Button tone="studio" variant={running ? "destructive" : "primary"} disabled={busy} onClick={() => void archive()}>{action}</Button></>}>
    {error && <p role="alert">{error}</p>}
  </StudioDialog></div>;
}
