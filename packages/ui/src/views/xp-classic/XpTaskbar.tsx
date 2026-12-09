"use client";

import { useState } from "react";
import type { XpItemRef } from "./model";
import { XP } from "./tokens";

export interface XpStartEntry { ref: XpItemRef; title: string }

/** The taskbar: Start (chats, terminals, Switch view…, Settings), a button per window, and the clock. */
export function XpTaskbar({ tasks, entries, clock, onTask, onOpen, onSwitchView, onSettings }: {
  tasks: { key: string; title: string; active: boolean; minimized: boolean }[];
  entries: { chats: XpStartEntry[]; terminals: XpStartEntry[] };
  clock: string;
  onTask(key: string): void;
  onOpen(ref: XpItemRef): void;
  onSwitchView?(): void;
  onSettings?(): void;
}) {
  const [open, setOpen] = useState(false);
  const pick = (action: () => void) => { setOpen(false); action(); };
  return (
    <>
      {open ? (
        <nav aria-label="Start menu" style={{ position: "absolute", left: 0, bottom: 30, width: 300, maxHeight: "70%", overflow: "auto", zIndex: 10_001,
          background: "#fff", border: `2px solid ${XP.blueDark}`, borderRadius: "8px 8px 0 0", fontFamily: XP.font, fontSize: 12 }}>
          <div style={{ background: XP.titlebar, color: "#fff", fontWeight: 700, padding: "10px 12px", fontSize: 14 }}>Matrix</div>
          <StartGroup label="Chats" entries={entries.chats} onOpen={(ref) => pick(() => onOpen(ref))} empty="No chats yet" />
          <StartGroup label="Terminals" entries={entries.terminals} onOpen={(ref) => pick(() => onOpen(ref))} empty="No terminals yet" />
          <div style={{ borderTop: `1px solid ${XP.chrome}`, padding: 4, display: "flex", flexDirection: "column" }}>
            {onSwitchView ? <StartButton onClick={() => pick(onSwitchView)}>Switch view…</StartButton> : null}
            {onSettings ? <StartButton onClick={() => pick(onSettings)}>Settings</StartButton> : null}
          </div>
        </nav>
      ) : null}
      <footer style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 30, display: "flex", alignItems: "stretch", gap: 4, zIndex: 10_000,
        background: XP.titlebar, borderTop: `1px solid ${XP.blueLight}`, color: "#fff", fontFamily: XP.font, userSelect: "none" }}>
        <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}
          style={{ padding: "0 18px 0 12px", background: XP.start, color: "#fff", fontWeight: 700, fontStyle: "italic", fontSize: 16, border: 0, borderRadius: "0 10px 10px 0" }}>
          start
        </button>
        <div role="toolbar" aria-label="Open windows" style={{ flex: 1, display: "flex", gap: 3, padding: "3px 4px", minWidth: 0 }}>
          {tasks.map((task) => (
            <button key={task.key} type="button" aria-pressed={task.active} onClick={() => onTask(task.key)}
              style={{ width: 160, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left", padding: "0 8px", fontSize: 11,
                color: "#fff", border: "1px solid rgba(0,0,0,0.3)", borderRadius: 3, opacity: task.minimized ? 0.8 : 1,
                background: task.active ? "#1e52b7" : "#3c81f3" }}>
              {task.title}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", alignItems: "center", padding: "0 12px", fontSize: 11, background: "#0f8ff0", borderLeft: "1px solid #0b6ccf" }}>{clock}</div>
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
