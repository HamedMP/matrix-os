import { Reply } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

/** 34.12 reply chip above the composer: "Replying to “…”" with ✕. Only the message id is sent; the gateway quotes it. */
export function ReplyChip({ label, onClear }: { label: string; onClear(): void }) {
  const text = label.replace(/\s+/g, " ").trim();
  return (
    <div className="ph-no-capture mx-auto mb-1.5 flex w-full max-w-[808px] items-center gap-2 px-6 text-xs" style={{ color: "var(--text-secondary)" }} data-testid="reply-chip">
      <HugeiconsIcon icon={Reply} size={13} strokeWidth={1.8} aria-hidden="true" />
      <span className="min-w-0 truncate">Replying to “{text.length > 80 ? `${text.slice(0, 79)}…` : text}”</span>
      <button type="button" aria-label="Cancel reply" onClick={onClear} className="ml-auto rounded px-1 hover:bg-[var(--surface-hover)]">✕</button>
    </div>
  );
}
