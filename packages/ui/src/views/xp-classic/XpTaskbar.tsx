"use client";

import { useState } from "react";
import type { XpItemRef } from "./model";
import type { TaskbarProps } from "../windowed/WindowedView";

export interface XpStartEntry { ref: XpItemRef; title: string }

const shortcuts = ["Terminals", "Chats", "Agents", "Files"] as const;

export function XpTaskbar({ tasks, entries, clock, activityLabel, onTask, onOpen, onSwitchView, onSettings, onOpenPane }: TaskbarProps) {
  const [menu, setMenu] = useState<"Start" | "Terminals" | "Chats" | null>(null);
  const pick = (action: () => void) => { setMenu(null); action(); };
  return (
    <>
      <nav className="xp-shortcuts" aria-label="Desktop shortcuts">
        {shortcuts.map(name => (
          <button key={name} type="button" disabled={(name === "Agents" || name === "Files") && !onOpenPane}
            onClick={() => {
              if (name === "Chats" || name === "Terminals") setMenu(menu === name ? null : name);
              else pick(() => onOpenPane?.(name === "Agents" ? "agents" : "files"));
            }}>
            <span aria-hidden="true" />{name}
          </button>
        ))}
      </nav>
      {menu ? (
        <nav className="xp-start-menu" aria-label={menu === "Start" ? "Start menu" : menu}
          onKeyDown={event => { if (event.key === "Escape") setMenu(null); }}>
          <div className="xp-menu-heading">{menu === "Start" ? "Matrix" : menu}</div>
          {menu !== "Terminals" && <StartGroup label="Chats" entries={entries.chats} onOpen={(ref) => pick(() => onOpen(ref))} empty="No chats yet" />}
          {menu !== "Chats" && <StartGroup label="Terminals" entries={entries.terminals} onOpen={(ref) => pick(() => onOpen(ref))} empty="No terminals yet" />}
          {menu === "Start" && <div className="xp-start-actions">
            {onSwitchView ? <StartButton onClick={() => pick(onSwitchView)}>Switch view…</StartButton> : null}
            {onSettings ? <StartButton onClick={() => pick(onSettings)}>Settings</StartButton> : null}
          </div>}
        </nav>
      ) : null}
      <footer className="xp-taskbar">
        <button className="xp-start" type="button" aria-expanded={menu === "Start"}
          onClick={() => setMenu(menu === "Start" ? null : "Start")}>start</button>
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
    <div style={{ padding: 4 }}>
      <div style={{ padding: "4px 8px", color: "#555", fontWeight: 700 }}>{label}</div>
      {entries.length === 0 ? <div style={{ padding: "2px 8px", color: "#888" }}>{empty}</div> : entries.map((entry) => (
        <StartButton key={`${entry.ref.kind}:${entry.ref.id}`} onClick={() => onOpen(entry.ref)}>{entry.title}</StartButton>
      ))}
    </div>
  );
}

function StartButton({ onClick, children }: { onClick(): void; children: string }) {
  return (
    <button type="button" onClick={onClick} style={{ textAlign: "left", padding: "5px 8px", border: 0, background: "transparent", fontSize: 12, borderRadius: 3, color: "#111" }}>
      {children}
    </button>
  );
}
