"use client";

import * as Popover from "@radix-ui/react-popover";
import { useCallback, useState, type ReactNode } from "react";
import type { XpItemRef } from "./model";
import type { TaskbarProps } from "../windowed/WindowedView";

export interface XpStartEntry { ref: XpItemRef; title: string }

function XpMenu({ name, children }: { name: "Start" | "Terminals" | "Chats"; children: ReactNode }) {
  const [desktop, setDesktop] = useState<HTMLElement | null>(null);
  const anchor = useCallback((button: HTMLButtonElement | null) => {
    setDesktop(button?.closest<HTMLElement>(".xp-classic") ?? null);
  }, []);
  const start = name === "Start";
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button ref={anchor} type="button" className={start ? "xp-start" : undefined}>
          {start ? "start" : <><span aria-hidden="true" />{name}</>}
        </button>
      </Popover.Trigger>
      <Popover.Portal container={desktop}>
        <Popover.Content className="xp-start-menu" aria-label={start ? "Start menu" : name}
          side={start ? "top" : "left"} align="start" sideOffset={4} collisionPadding={4}>
          <div className="xp-menu-heading">{start ? "Matrix" : name}</div>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function XpTaskbar({ tasks, entries, clock, activityLabel, onTask, onOpen, onSwitchView, onSettings, onOpenPane }: TaskbarProps) {
  const chats = <StartGroup label="Chats" entries={entries.chats} onOpen={onOpen} empty="No chats yet" />;
  const terminals = <StartGroup label="Terminals" entries={entries.terminals} onOpen={onOpen} empty="No terminals yet" />;
  return (
    <>
      <nav className="xp-shortcuts" aria-label="Desktop shortcuts">
        <XpMenu name="Terminals">{terminals}</XpMenu>
        <XpMenu name="Chats">{chats}</XpMenu>
        {(["agents", "files"] as const).map(pane => (
          <button key={pane} type="button" disabled={!onOpenPane} onClick={() => onOpenPane?.(pane)}>
            <span aria-hidden="true" />{pane === "agents" ? "Agents" : "Files"}
          </button>
        ))}
      </nav>
      <footer className="xp-taskbar">
        <XpMenu name="Start">
          {chats}{terminals}
          {(onSwitchView || onSettings) && <div className="xp-start-actions">
            {onSwitchView && <StartButton onClick={onSwitchView}>Switch view…</StartButton>}
            {onSettings && <StartButton onClick={onSettings}>Settings</StartButton>}
          </div>}
        </XpMenu>
        <div role="toolbar" aria-label="Open windows">
          {tasks.map(task => (
            <button key={task.key} type="button" aria-pressed={task.active} onClick={() => onTask(task.key)}>
              {task.title}
            </button>
          ))}
        </div>
        <span className="xp-taskbar-status">{activityLabel ?? clock}</span>
      </footer>
    </>
  );
}

function StartGroup({ label, entries, onOpen, empty }: { label: string; entries: XpStartEntry[]; onOpen(ref: XpItemRef): void; empty: string }) {
  return (
    <div className="xp-start-group">
      <strong>{label}</strong>
      {entries.length === 0 ? <span>{empty}</span> : entries.map(entry => (
        <StartButton key={`${entry.ref.kind}:${entry.ref.id}`} onClick={() => onOpen(entry.ref)}>{entry.title}</StartButton>
      ))}
    </div>
  );
}

function StartButton({ onClick, children }: { onClick(): void; children: string }) {
  return <Popover.Close asChild><button type="button" onClick={onClick}>{children}</button></Popover.Close>;
}
