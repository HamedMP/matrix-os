import { X } from "lucide-react";
import { SideChatPanel, type SideChatClient } from "./SideChatPanel.js";

/**
 * 34.12 "/btw side chat · Doesn't interrupt the main plan". An overlay anchored to the chat; it never pushes the
 * transcript. The side chat reads the main chat (up to the fork point) and never changes it.
 */
export function BtwSheet({ open, asking, error, revision, chatId, chatTitle, client, onClose, onSendToMain, onRetry, placement = "chat" }: {
  open: boolean; asking: boolean; error: string | null; revision: number;
  /** Sends the failed question again. */
  onRetry?: (() => void) | null;
  chatId: string; chatTitle?: string; client: SideChatClient | null;
  onClose(): void; onSendToMain(text: string): void;
  /** `chat`: bottom-right of the chat pane; `composer`: just above the composer card. */
  placement?: "chat" | "composer";
}) {
  if (!open || !client) return null;
  return (
    <aside aria-label="/btw side chat" className={`ph-no-capture absolute${placement === "composer" ? "bottom-full right-0 mb-2" : "bottom-24 right-4"} z-20 flex max-h-[60vh] w-[min(26rem,calc(100%-2rem))] flex-col overflow-hidden rounded-xl border shadow-lg`}
      style={{
        borderColor: "var(--border-default)",
        background: "var(--studio-surface-raised, var(--surface-base, var(--bg-overlay, var(--popover, var(--matrix-card)))))",
      }} data-testid="btw-sheet">
      <header className="flex items-center gap-2 border-b px-3 py-2" style={{ borderColor: "var(--border-default)" }}>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>/btw side chat</p>
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>Doesn't interrupt the main plan</p>
        </div>
        <button type="button" aria-label="Close side chat" onClick={onClose} className="rounded p-1 focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
          <X size={14} aria-hidden />
        </button>
      </header>
      {asking ? <p role="status" className="px-3 py-2 text-xs" style={{ color: "var(--text-secondary)" }}>Asking on the side…</p> : null}
      {error ? (
        <p role="alert" className="flex items-center gap-2 px-3 py-2 text-xs" style={{ color: "var(--studio-tint-text-failed, var(--danger-text, var(--destructive-text, var(--text-primary))))" }}>
          {error}
          {onRetry ? <button type="button" className="underline" onClick={onRetry}>Retry</button> : null}
        </p>
      ) : null}
      {asking ? null : <SideChatPanel key={`${chatId}:${revision}`} chatId={chatId} {...(chatTitle ? { chatTitle } : {})} client={client} onSendToMain={onSendToMain} />}
    </aside>
  );
}
