import type { KeyboardEvent } from "react";
import { SideChatPanel, type SideChatClient } from "./SideChatPanel.js";
import { DANGER_TEXT_COLOR } from "../status-text.js";

const SIDE_CHAT_PANEL_WIDTH = 360;
const SIDE_CHAT_PANEL_MIN_WIDTH = 320;

/**
 * Figma 5.12 `3067:22235`: the side chat (opened by /btw or the turn menu's "Fork side chat") as a docked, full-height
 * right panel. The host places it beside the transcript, never over it. "Side chat · forked from turn N" heads it with
 * a close ×; Escape from inside it closes it too. It reads the main chat (up to the fork turn) and never changes it.
 */
export function BtwSheet({ open, asking, error, revision, chatId, client, onClose, onSendToMain, onRetry }: {
  open: boolean; asking: boolean; error: string | null; revision: number;
  /** Sends the failed question again. */
  onRetry?: (() => void) | null;
  chatId: string; client: SideChatClient | null;
  onClose(): void; onSendToMain(text: string): void;
}) {
  if (!open || !client) return null;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  };
  const notice = asking ? <p role="status" className="text-xs" style={{ color: "var(--text-secondary)" }}>Asking on the side…</p>
    : error ? (
      <p role="alert" className="flex items-center gap-2 text-xs" style={{ color: DANGER_TEXT_COLOR }}>
        {error}
        {onRetry ? <button type="button" className="underline" onClick={onRetry}>Retry</button> : null}
      </p>
    ) : null;
  return (
    // Figma 5.12 `3067:22235` draws the panel 360 px wide. It never shrinks below a one-line header and a full "Ask on
    // the side…" composer; the host's transcript column (min-width 0) gives up the room instead.
    <aside aria-label="Side chat" data-placement="docked-right" data-testid="btw-sheet" onKeyDown={onKeyDown}
      className="ph-no-capture flex h-full min-h-0 shrink-0 flex-col border-l"
      style={{ width: SIDE_CHAT_PANEL_WIDTH, minWidth: SIDE_CHAT_PANEL_MIN_WIDTH, borderColor: "var(--border-default)",
        background: "var(--surface-base, var(--matrix-card, #fff))" }}>
      <SideChatPanel key={`${chatId}:${revision}`} chatId={chatId} client={client} onSendToMain={onSendToMain} onClose={onClose} notice={notice} />
    </aside>
  );
}
