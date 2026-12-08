"use client";

import type { ReactNode } from "react";
import { XP } from "./tokens";

/** One XP Classic window: title bar with minimize and close, and the host's content for the item. */
export function XpWindowFrame({ title, active, x, y, w, h, z, onFocus, onMinimize, onClose, children }: {
  title: string; active: boolean; x: number; y: number; w: number; h: number; z: number;
  onFocus(): void; onMinimize(): void; onClose(): void; children: ReactNode;
}) {
  return (
    <section
      role="region"
      aria-label={title}
      onPointerDown={onFocus}
      style={{ position: "absolute", left: x, top: y, width: w, height: h, zIndex: z, display: "flex", flexDirection: "column",
        border: `1px solid ${XP.blueDark}`, borderRadius: "8px 8px 0 0", background: XP.chrome, boxShadow: "2px 2px 8px rgba(0,0,0,0.35)", fontFamily: XP.font }}
    >
      <header style={{ height: 28, display: "flex", alignItems: "center", gap: 6, padding: "0 4px 0 8px", borderRadius: "7px 7px 0 0",
        background: active ? XP.titlebar : XP.titlebarInactive, color: "#fff", fontWeight: 700, fontSize: 13, textShadow: "1px 1px #0a1e66" }}>
        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</span>
        <CaptionButton label={`Minimize ${title}`} onClick={onMinimize}>_</CaptionButton>
        <CaptionButton label={`Close ${title}`} onClick={onClose} danger>×</CaptionButton>
      </header>
      <div style={{ flex: 1, minHeight: 0, overflow: "hidden", background: "#fff", margin: 3, border: `1px solid ${XP.bevelDark}` }}>{children}</div>
    </section>
  );
}

function CaptionButton({ label, onClick, danger, children }: { label: string; onClick(): void; danger?: boolean; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} onPointerDown={(event) => event.stopPropagation()} onClick={onClick}
      style={{ width: 21, height: 21, borderRadius: 3, border: "1px solid #fff", color: "#fff", fontWeight: 700, lineHeight: "18px", fontSize: 13,
        background: danger ? "linear-gradient(to bottom, #e37a5a, #c23b14)" : "linear-gradient(to bottom, #3c7cf0, #1a5ad6)" }}>
      {children}
    </button>
  );
}
