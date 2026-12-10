import { Archive, Bot, Copy, FolderOpen, FolderPlus, Globe, LayoutGrid, MessageSquare, Settings, SquareTerminal } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useClient } from "@/platform/client";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { allCommands, runCommand } from "@/shell/commands";
import { Menu, MenuItem, MenuSeparator } from "@matrix-os/studio-ui";
import { openAddProject } from "./AddProject";
import { launch } from "./LaunchPicker";
import { archiveProject } from "./projects";
import { formatKeys, IS_MAC } from "@/platform/keys";

/**
 * Right-click menus in the sidebar: a computer (Figma L10.4 `3186:143863`) and a project
 * (L10.3 `3186:143195`). Only actions that work today are listed; the rest of Figma's items
 * (rename, restart, disconnect, remove, ports, project settings) wait for their routes.
 */

type At = { x: number; y: number };

function Anchored({ at, label, title, onClose, children }: { at: At; label: string; title: string; onClose(): void; children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <>
      {createPortal(<span ref={anchor} aria-hidden className="pointer-events-none fixed size-0" style={{ left: at.x, top: at.y }} />, document.body)}
      <Menu anchor={anchor} open onClose={onClose} label={label} title={title} width={232}>{children}</Menu>
    </>
  );
}

const hasNewTab = (id: string) => registry.newTab.some((action) => action.id === id);
const hasCommand = (id: string) => allCommands().some((command) => command.id === id);

export function ComputerMenu({ computer, label, at, onClose }: { computer: string; label: string; at: At; onClose(): void }) {
  const client = useClient();
  const run = (action: () => void) => () => { onClose(); action(); };
  const ctx = () => shellContext(client);
  const newTab = (id: string) => registry.newTab.find((action) => action.id === id)?.run(ctx(), computer);
  return (
    <Anchored at={at} label="Computer" title={label} onClose={onClose}>
      <MenuItem icon={SquareTerminal} shortcut={formatKeys("mod+t", IS_MAC)} onSelect={run(() => launch(client, { kind: "terminal", computer, project: null, split: false }))}>New terminal</MenuItem>
      <MenuItem icon={MessageSquare} onSelect={run(() => launch(client, { kind: "chat", computer, project: null, split: false }))}>New chat</MenuItem>
      {hasNewTab("files.new-tab") ? <MenuItem icon={FolderOpen} onSelect={run(() => newTab("files.new-tab"))}>Open Files</MenuItem> : null}
      {hasNewTab("browser.new-tab") ? <MenuItem icon={Globe} onSelect={run(() => newTab("browser.new-tab"))}>Open browser here</MenuItem> : null}
      <MenuItem icon={FolderPlus} onSelect={run(() => openAddProject(computer))}>Add project…</MenuItem>
      {hasCommand("computers.settings") ? (
        <>
          <MenuSeparator />
          <MenuItem icon={Settings} onSelect={run(() => { const command = allCommands().find((candidate) => candidate.id === "computers.settings"); if (command) runCommand(command, ctx()); })}>Computer settings…</MenuItem>
        </>
      ) : null}
    </Anchored>
  );
}

export function ProjectMenu({ computer, project, at, onClose }: {
  computer: string; project: { id: string; slug: string; cwd: string; name: string }; at: At; onClose(): void;
}) {
  const client = useClient();
  const run = (action: () => void) => () => { onClose(); action(); };
  const ctx = () => shellContext(client);
  const where = { id: project.id, cwd: project.cwd };
  const board = allCommands().find((command) => command.id === "agents.board");
  return (
    <Anchored at={at} label="Project" title={project.name} onClose={onClose}>
      <MenuItem icon={Bot} onSelect={run(() => launch(client, { kind: "agent", computer, project: where, split: false }))}>New agent session</MenuItem>
      <MenuItem icon={SquareTerminal} onSelect={run(() => launch(client, { kind: "terminal", computer, project: where, split: false }))}>New terminal</MenuItem>
      <MenuItem icon={MessageSquare} onSelect={run(() => launch(client, { kind: "chat", computer, project: where, split: false }))}>New chat</MenuItem>
      {board ? <MenuItem icon={LayoutGrid} onSelect={run(() => runCommand(board, ctx()))}>Open board</MenuItem> : null}
      <MenuItem icon={Copy} onSelect={run(() => {
        const path = `~/${project.cwd}`;
        void navigator.clipboard.writeText(path)
          .then(() => ctx().notify({ id: "project-path", tone: "success", title: "Path copied", body: path }))
          .catch((error: unknown) => console.warn("[studio] copy path failed", error instanceof Error ? error.name : "unknown"));
      })}>Copy path</MenuItem>
      <MenuSeparator />
      <MenuItem icon={Archive} onSelect={run(() => void archiveProject(client, computer, project, ctx()))}>Archive project</MenuItem>
    </Anchored>
  );
}
