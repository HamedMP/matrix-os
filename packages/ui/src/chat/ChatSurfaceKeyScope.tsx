import type { ReactNode } from "react";
import { useChatSurfaceKeys, type ChatSurfaceActions } from "./chat-surface-commands.js";

/**
 * The Chat composer region as one key scope (`useChatSurfaceKeys`), for a host whose composer is not one element.
 * `display: contents`, so wrapping the composer never changes its layout.
 */
export function ChatSurfaceKeyScope({ enabled, stop, openModelPicker, modelPickerShortcut, children }: ChatSurfaceActions & { enabled: boolean; children: ReactNode }) {
  const onKeyDown = useChatSurfaceKeys(enabled, { stop, openModelPicker, modelPickerShortcut });
  return <div data-slot="chat-surface-keys" style={{ display: "contents" }} onKeyDown={onKeyDown}>{children}</div>;
}
