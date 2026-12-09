"use client";

import { useState } from "react";
import type { WindowFrameProps } from "../windowed/WindowedView";

export function XpWindowFrame({ item, computerLabel, title, x, y, w, h, z, onFocus, onMinimize, onClose, children }: WindowFrameProps) {
  const [maximized, setMaximized] = useState(false);
  const caption = item.kind === "chat" ? `Chat — ${title}` : [title, computerLabel].filter(Boolean).join(" — ");
  const bounds = maximized ? { inset: "0 0 var(--xp-taskbar-height)" } : {
    left: `clamp(0px, ${x}px, 100% - ${w}px)`,
    top: `clamp(0px, ${y}px, 100% - ${h}px - var(--xp-taskbar-height))`,
    width: w, height: h,
  };

  return (
    <section aria-label={title} className="xp-window" onPointerDown={onFocus} style={{ ...bounds, zIndex: z }}>
      <header className="xp-caption">
        <span>{caption}</span>
        <button type="button" aria-label={`Minimize ${title}`} onClick={onMinimize}>−</button>
        <button type="button" aria-label={`${maximized ? "Restore" : "Maximize"} ${title}`}
          onClick={() => setMaximized(value => !value)}>{maximized ? "❐" : "□"}</button>
        <button type="button" aria-label={`Close ${title}`} className="xp-close" onClick={onClose}>×</button>
      </header>
      <div className="xp-window-body">{children}</div>
    </section>
  );
}
