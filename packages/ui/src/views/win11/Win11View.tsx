"use client";

import { WindowedView, type WindowedViewProps } from "../windowed/WindowedView";
import { Win11Taskbar, Win11WindowFrame } from "./Win11Chrome";
import { WIN11 } from "./tokens";

export type Win11ViewProps = WindowedViewProps;

/** Win11 (view:matrix.win11, spec 2773 V10): a skin over the same chats and terminals as Studio. */
export function Win11View(props: Win11ViewProps) {
  return <WindowedView {...props} label="Win11" background={WIN11.desktop} Frame={Win11WindowFrame} Taskbar={Win11Taskbar} />;
}
