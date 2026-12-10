import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Archive } from "lucide-react";
import { TerminalRefSchema, TerminalTabSchema } from "@matrix-os/contracts";
import { spawnedNodeId, type AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { Button } from "../Button.js";
import { registerSidebarRowMenu, type RowMenuContext } from "../studio/registry/registries.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { AgentsClientError, type AgentsClient } from "./agents-client.js";
import type { AgentsInboxStore } from "./inbox-store.js";

type Store = Pick<AgentsInboxStore, "clientFor" | "getSnapshot" | "subscribe">;
type TerminalArchiveRef = Parameters<AgentsClient["sessions"]["archiveTerminal"]>[0];
type ArchiveTarget =
  | { kind: "node"; node: AgentNode }
  | { kind: "terminal"; context: RowMenuContext; ref: TerminalArchiveRef; title: string };
type Selection = ArchiveTarget & { client: AgentsClient };
const SESSION_CHANGED = "This session changed. Close this dialog and select the session again.";
const EMPTY: Readonly<Record<string, AgentNode>> = {};
const isRunning = (node: AgentNode) => node.state === "live" || node.state === "starting";

export function SidebarAgentArchive({ store, rowComputerId, runtimeSlot, readReportedAgentTitle }: {
  store: Store; rowComputerId: string; runtimeSlot: string;
  readReportedAgentTitle?: (context: RowMenuContext) => string | undefined;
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
    function target(context: RowMenuContext): ArchiveTarget | undefined {
      const { computerId, id, incarnation } = context;
      if (computerId !== rowComputerId || !incarnation) return;
      const node = byTab.get(id)?.find(node => spawnedNodeId(node.computerId, node, incarnation) === node.id);
      if (node) return { kind: "node", node };

      const [workspaceId, tabId, extra] = id.split(":");
      if (extra !== undefined || !TerminalTabSchema.shape.incarnation.safeParse(incarnation).success) return;
      const parsed = TerminalRefSchema.safeParse({ workspaceId, tabId });
      if (!parsed.success) return;
      const title = readReportedAgentTitle?.(context);
      if (title) return { kind: "terminal", context, ref: { ...parsed.data, incarnation }, title };
    }
    return registerSidebarRowMenu({
      id: "agents.session.archive", rowKinds: ["session"], group: "destructive", order: 20,
      flag: "studio_v2_agents", label: "Archive", icon: Archive, destructive: false,
      when: ctx => Boolean(target(ctx) && store.clientFor(runtimeSlot)),
      run: ctx => {
        const match = target(ctx);
        const client = store.clientFor(runtimeSlot);
        if (match && client) { setError(""); setSelected({ ...match, client }); }
      },
    });
  }, [byTab, readReportedAgentTitle, rowComputerId, runtimeSlot, store]);

  async function archive() {
    if (!selected || submitting.current) return;
    if (selected.client !== store.clientFor(runtimeSlot)) {
      setError(SESSION_CHANGED);
      return;
    }
    let submit: () => Promise<AgentNode>;
    if (selected.kind === "node") {
      const current = readNodes()[selected.node.id];
      if (!current || current.archived || current.state === "removed" || isRunning(current) !== isRunning(selected.node)) {
        setError(SESSION_CHANGED);
        return;
      }
      submit = () => selected.client.sessions.archive(current.id, isRunning(current));
    } else {
      if (!readReportedAgentTitle?.(selected.context)) {
        setError(SESSION_CHANGED);
        return;
      }
      submit = () => selected.client.sessions.archiveTerminal(selected.ref);
    }
    submitting.current = true;
    setBusy(true);
    try {
      await submit();
      setSelected(null);
    } catch (failure: unknown) {
      console.warn("[agents] sidebar archive failed:", failure instanceof Error ? failure.name : "unknown");
      const stale = failure instanceof AgentsClientError && selected.kind === "terminal"
        && (failure.code === "stale_revision" || failure.code === "not_found");
      setError(stale ? SESSION_CHANGED : "Couldn’t archive this session. Try again.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (!selected) return null;
  const running = selected.kind === "terminal" || isRunning(selected.node);
  const title = selected.kind === "node" ? selected.node.name : selected.title;
  const action = running ? "Stop and archive" : "Archive";
  const close = () => { if (!submitting.current) setSelected(null); };
  return <div className="ph-no-capture"><StudioDialog open onClose={close} title={`${action} ${title}?`}
    description={running ? "Stopping ends this terminal. Its worktree and session history stay." : "You can restore this session from Session history."}
    footer={<><Button tone="studio" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
      <Button tone="studio" variant={running ? "destructive" : "primary"} disabled={busy} onClick={() => void archive()}>{action}</Button></>}>
    {error && <p role="alert">{error}</p>}
  </StudioDialog></div>;
}
