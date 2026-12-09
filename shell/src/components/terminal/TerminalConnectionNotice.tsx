import type { CSSProperties } from "react";
import { Button } from "@/components/ui/button";

export const TERMINAL_OVERLAY_BASE_STYLE: CSSProperties = {
  position: "absolute",
  top: 8,
  left: 8,
  right: 8,
  zIndex: 20,
  color: "#fff",
  borderRadius: 8,
  padding: "8px 12px",
  display: "flex",
  alignItems: "center",
  gap: 8,
  fontSize: 13,
  boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
};

export type ConnectionNotice = "reconnecting" | "disconnected" | "watching" | "elsewhere";

const noticeText: Record<ConnectionNotice, string> = {
  reconnecting: "Reconnecting terminal...",
  disconnected: "Terminal disconnected",
  watching: "Watching this terminal.",
  elsewhere: "Live on another device.",
};

export function TerminalConnectionNotice({ notice, top, observeFirst, onClaim }: {
  notice: ConnectionNotice;
  top: number;
  observeFirst: boolean;
  onClaim(): void;
}) {
  const action = notice === "watching" ? "Take control"
    : notice === "elsewhere" ? (observeFirst ? "Resume here" : "Continue here") : null;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        ...TERMINAL_OVERLAY_BASE_STYLE,
        top,
        left: "50%",
        right: "auto",
        transform: "translateX(-50%)",
        width: "max-content",
        maxWidth: "calc(100% - 32px)",
        background: notice === "reconnecting" ? "rgba(146, 64, 14, 0.95)" : "rgba(63, 63, 70, 0.95)",
      }}
    >
      <span>{noticeText[notice]}</span>
      {action ? <Button type="button" variant="secondary" size="xs" onClick={onClaim}>{action}</Button> : null}
    </div>
  );
}
