"use client";

import { WindowedView, type WindowedTerminalList, type WindowedViewProps } from "../windowed/WindowedView";
import { XpTaskbar } from "./XpTaskbar";
import { XpWindowFrame } from "./XpWindowFrame";
import type { XpLayout, XpItemRef } from "./model";
import "./xp-classic.css";

export type XpTerminalList = WindowedTerminalList;
export type XpClassicViewProps = WindowedViewProps;

function initialBounds(layout: XpLayout, ref: XpItemRef) {
  const offset = (layout.windows.filter(window => window.ref.kind === ref.kind).length % 8) * 28;
  return ref.kind === "terminal"
    ? { x: 60 + offset, y: 60 + offset, w: 700, h: 380 }
    : { x: 560 + offset, y: 300 + offset, w: 620, h: 320 };
}

/** XP Classic (view:matrix.xp-classic, spec 2773 V10): a skin over the same chats and terminals as Studio. */
export function XpClassicView(props: XpClassicViewProps) {
  return <WindowedView {...props} label="XP Classic" className="xp-classic" background="var(--xp-sky)" initialBounds={initialBounds} Frame={XpWindowFrame} Taskbar={XpTaskbar} />;
}
