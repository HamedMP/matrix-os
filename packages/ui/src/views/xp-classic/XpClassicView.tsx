"use client";

import { WindowedView, type WindowedTerminalList, type WindowedViewProps } from "../windowed/WindowedView";
import { XpTaskbar } from "./XpTaskbar";
import { XpWindowFrame } from "./XpWindowFrame";
import { XP } from "./tokens";

export type XpTerminalList = WindowedTerminalList;
export type XpClassicViewProps = WindowedViewProps;

/** XP Classic (view:matrix.xp-classic, spec 2773 V10): a skin over the same chats and terminals as Studio. */
export function XpClassicView(props: XpClassicViewProps) {
  return <WindowedView {...props} label="XP Classic" background={XP.desktop} Frame={XpWindowFrame} Taskbar={XpTaskbar} />;
}
