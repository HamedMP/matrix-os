"use client";

import { useState, type ReactNode } from "react";
import type { XpItemRef } from "../xp-classic/model";
import { WIN11 } from "./tokens";

/** One Win11 window: a flat title bar with minimize and close, rounded corners, the host's content. */
export function Win11WindowFrame({ title, active, x, y, w, h, z, onFocus, onMinimize, onClose, children }: {
  title: string; active: boolean; x: number; y: number; w: number; h: number; z: number;
  onFocus(): void; onMinimize(): void; onClose(): void; children: ReactNode;
}) {
  return (
    <section aria-label={title} onPointerDown={onFocus}
      style={{ position: "absolute", left: x, top: y, width: w, height: h, zIndex: z, display: "flex", flexDirection: "column", overflow: "hidden",
        borderRadius: 8, border: `1px solid ${WIN11.border}`, background: WIN11.surface, fontFamily: WIN11.font,
        boxShadow: active ? "0 8px 28px rgba(0,0,0,0.28)" : "0 2px 10px rgba(0,0,0,0.16)" }}>
      <header style={{ height: 32, display: "flex", alignItems: "center", paddingLeft: 12, fontSize: 12, color: active ? WIN11.text : WIN11.muted }}>
        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</span>
        <CaptionButton label={`Minimize ${title}`} onClick={onMinimize}>—</CaptionButton>
        <CaptionButton label={`Close ${title}`} onClick={onClose} danger>✕</CaptionButton>
      </header>
      <div style={{ flex: 1, minHeight: 0, overflow: "hidden", background: "#fff" }}>{children}</div>
    </section>
  );
}

function CaptionButton({ label, onClick, danger, children }: { label: string; onClick(): void; danger?: boolean; children: ReactNode }) {
  const [hover, setHover] = useState(false);
  return (
    <button type="button" aria-label={label} onPointerDown={(event) => event.stopPropagation()} onClick={onClick}
      onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
      style={{ width: 46, height: 32, border: 0, fontSize: 11, color: hover && danger ? "#fff" : WIN11.text,
        background: hover ? (danger ? "#c42b1c" : "rgba(0,0,0,0.06)") : "transparent" }}>
      {children}
    </button>
  );
}

export interface Win11StartEntry { ref: XpItemRef; title: string }

/** The centered taskbar: Start (chats, terminals, Switch view…, Settings), a button per window, the clock. */
export function Win11Taskbar({ tasks, entries, clock, onTask, onOpen, onSwitchView, onSettings }: {
  tasks: { key: string; title: string; active: boolean; minimized: boolean }[];
  entries: { chats: Win11StartEntry[]; terminals: Win11StartEntry[] };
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
        <nav aria-label="Start menu" style={{ position: "absolute", left: "50%", bottom: 56, transform: "translateX(-50%)", width: 520, maxHeight: "70%", overflow: "auto",
          zIndex: 10_001, background: WIN11.surface, border: `1px solid ${WIN11.border}`, borderRadius: 8, padding: 16, fontFamily: WIN11.font, fontSize: 12,
          boxShadow: "0 16px 40px rgba(0,0,0,0.3)" }}>
          <StartGroup label="Chats" entries={entries.chats} empty="No chats yet" onOpen={(ref) => pick(() => onOpen(ref))} />
          <StartGroup label="Terminals" entries={entries.terminals} empty="No terminals yet" onOpen={(ref) => pick(() => onOpen(ref))} />
          <div style={{ display: "flex", gap: 8, borderTop: `1px solid ${WIN11.border}`, paddingTop: 8 }}>
            {onSwitchView ? <StartButton onClick={() => pick(onSwitchView)}>Switch view…</StartButton> : null}
            {onSettings ? <StartButton onClick={() => pick(onSettings)}>Settings</StartButton> : null}
          </div>
        </nav>
      ) : null}
      <footer style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 48, zIndex: 10_000, display: "flex", alignItems: "center", justifyContent: "center",
        background: WIN11.taskbar, borderTop: `1px solid ${WIN11.border}`, backdropFilter: "blur(20px)", fontFamily: WIN11.font }}>
        <div role="toolbar" aria-label="Open windows" style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <button type="button" aria-label="start" aria-expanded={open} onClick={() => setOpen((value) => !value)}
            style={{ width: 40, height: 40, border: 0, borderRadius: 4, background: open ? "rgba(0,0,0,0.06)" : "transparent", display: "grid", placeItems: "center" }}>
            <span aria-hidden style={{ display: "grid", gridTemplateColumns: "8px 8px", gap: 2 }}>
              {[0, 1, 2, 3].map((i) => <span key={i} style={{ width: 8, height: 8, background: WIN11.accent, borderRadius: 1 }} />)}
            </span>
          </button>
          {tasks.map((task) => (
            <button key={task.key} type="button" aria-pressed={task.active} onClick={() => onTask(task.key)}
              style={{ height: 40, maxWidth: 160, padding: "0 10px", border: 0, borderRadius: 4, fontSize: 12, color: WIN11.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                background: task.active ? "rgba(0,0,0,0.06)" : "transparent", borderBottom: task.active ? `3px solid ${WIN11.accent}` : task.minimized ? `3px solid ${WIN11.muted}` : "3px solid transparent" }}>
              {task.title}
            </button>
          ))}
        </div>
        <div style={{ position: "absolute", right: 12, fontSize: 12, color: WIN11.text }}>{clock}</div>
      </footer>
    </>
  );
}

function StartGroup({ label, entries, empty, onOpen }: { label: string; entries: Win11StartEntry[]; empty: string; onOpen(ref: XpItemRef): void }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontWeight: 600, color: WIN11.text, marginBottom: 4 }}>{label}</div>
      {entries.length === 0 ? <div style={{ color: WIN11.muted }}>{empty}</div> : (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 2 }}>
          {entries.map((entry) => <StartButton key={`${entry.ref.kind}:${entry.ref.id}`} onClick={() => onOpen(entry.ref)}>{entry.title}</StartButton>)}
        </div>
      )}
    </div>
  );
}

function StartButton({ onClick, children }: { onClick(): void; children: string }) {
  return (
    <button type="button" onClick={onClick} style={{ textAlign: "left", padding: "6px 8px", border: 0, borderRadius: 4, background: "transparent", fontSize: 12, color: WIN11.text }}>
      {children}
    </button>
  );
}
