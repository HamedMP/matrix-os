import { useState } from "react";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { Menu } from "../studio/shell/Menu.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { AgentsClientError, type AgentsClient } from "./agents-client.js";
import { sessionMenu, type SessionMenuAction } from "./session-menu.js";
import { border } from "./agent-styles.js";

const UNDO_MS = 5_000;

/**
 * L10.2 agent-session menu from a row's ⋯. Rename and pin are optimistic through
 * the stream; archiving a running agent asks first; delete has a 5 s undo.
 */
export function AgentSessionMenu({ node, client, onOpen, onNotice }: {
  node: AgentNode;
  client: AgentsClient;
  onOpen(node: AgentNode, placement: "tab" | "side"): void;
  onNotice(notice: { text: string; undo?: () => void } | null): void;
}) {
  const [confirm, setConfirm] = useState<"archive" | "stop" | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");

  async function run(action: SessionMenuAction) {
    try {
      if (action === "open_tab" || action === "open_side") onOpen(node, action === "open_tab" ? "tab" : "side");
      else if (action === "rename") {
        setName(node.name);
        setRenaming(true);
      }
      else if (action === "pin") await client.sessions.pin(node.id, !node.pinned, node.revision);
      else if (action === "stop") setConfirm("stop");
      else if (action === "archive") {
        if (node.state === "live" || node.state === "starting") setConfirm("archive");
        else await client.sessions.archive(node.id, false);
      } else if (action === "delete") {
        await client.sessions.remove(node.id);
        const timer = setTimeout(() => onNotice(null), UNDO_MS);
        onNotice({ text: `Deleted ${node.name}`, undo: () => { clearTimeout(timer); onNotice(null); void client.sessions.restore(node.id); } });
      }
    } catch (error: unknown) {
      onNotice({ text: error instanceof AgentsClientError && error.code === "stale_revision" ? "It changed: try again" : error instanceof AgentsClientError && error.code === "conflict" ? "Stop it first" : "Something went wrong · Retry" });
    }
  }

  async function confirmed() {
    const kind = confirm;
    setConfirm(null);
    try {
      if (kind === "archive") await client.sessions.archive(node.id, true);
      else if (kind === "stop") await client.sessions.stop(node.id);
    } catch (error: unknown) {
      console.warn("[agents] session action failed:", error instanceof Error ? error.name : "unknown_error");
      onNotice({ text: "Something went wrong · Retry" });
    }
  }

  async function saveName() {
    setRenaming(false);
    if (!name.trim() || name.trim() === node.name) return;
    try {
      await client.sessions.rename(node.id, name.trim(), node.revision);
    } catch (error: unknown) {
      console.warn("[agents] rename failed:", error instanceof Error ? error.name : "unknown_error");
      onNotice({ text: "Rename failed · Retry" });
    }
  }

  const sections = sessionMenu(node).map((items, index) => ({
    id: index === 0 ? "main" : "danger",
    items: items.map((item) => ({ id: item.action, label: item.label, destructive: item.destructive, onSelect: () => { void run(item.action); } })),
  }));

  return <>
    {renaming
      ? <input autoFocus aria-label={`Rename ${node.name}`} value={name} maxLength={64} onChange={(event) => setName(event.target.value)}
        onBlur={() => { void saveName(); }} onKeyDown={(event) => { if (event.key === "Enter") void saveName(); if (event.key === "Escape") setRenaming(false); }}
        className="w-32 rounded border px-1 text-xs" style={border} />
      : <Menu sections={sections} label={`${node.name} actions`} align="end"
        trigger={<button type="button" aria-label={`${node.name} actions`} className="rounded px-1.5 text-xs">⋯</button>} />}
    <StudioDialog open={confirm !== null} onClose={() => setConfirm(null)} title={confirm === "archive" ? `Stop and archive ${node.name}?` : `Stop ${node.name}?`}
      description="The agent is still running. Stopping ends its terminal; its worktree and history stay."
      footer={<div className="flex w-full justify-end gap-2 text-xs">
        <button type="button" className="rounded-md px-2.5 py-1" onClick={() => setConfirm(null)}>Cancel</button>
        <button type="button" className="rounded-md px-2.5 py-1 font-medium" style={{ background: "var(--studio-status-failed, #B91C1C)", color: "var(--studio-action-primary-fg, white)" }} onClick={() => { void confirmed(); }}>
          {confirm === "archive" ? "Stop and archive" : "Stop agent"}
        </button>
      </div>} />
  </>;
}
