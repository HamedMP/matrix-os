import { CloudGlyph, LaptopGlyph, ServerGlyph, StudioGlyph } from "./icons";
import type { ComputerStatus, StudioComputer } from "@matrix-os/contracts/mobile";

type CardStatus = ComputerStatus | "checking";

// Theme status tokens, so Dark and custom themes follow (ui-review 3ea5b4a9b0).
const DOT: Record<CardStatus, string> = { online: "bg-success", working: "bg-warning", reconnecting: "bg-warning", offline: "bg-muted-foreground/50", sleeping: "bg-[var(--info)]", checking: "bg-muted-foreground/50" };
const WORD: Record<ComputerStatus, string> = { online: "Online", working: "Working", reconnecting: "Reconnecting", offline: "Offline", sleeping: "Asleep" };

/** Web twin of M/Computer card `3211:258`. */
export function WebComputerCard({ title, caption, status, kind, selected, onSelect }: {
  title: string; caption: string; status: CardStatus; kind: StudioComputer["kind"] | "all"; selected: boolean; onSelect: () => void;
}) {
  const Icon = kind === "all" ? StudioGlyph : kind === "owned" ? LaptopGlyph : kind === "self_hosted" ? ServerGlyph : CloudGlyph;
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={status === "checking" ? `${title}, ${caption}` : `${title}, ${WORD[status]}, ${caption}`}
      onClick={onSelect}
      className={`flex min-h-[92px] w-[148px] shrink-0 flex-col gap-1 rounded-[14px] border p-3 text-left ${selected ? "border-border bg-secondary" : "border-border bg-background"} ${status === "offline" || status === "sleeping" ? "opacity-60" : ""}`}
    >
      <span className="mb-1 flex items-center justify-between">
        <Icon className="size-5" aria-hidden />
        <span className={`size-2 rounded-full ${DOT[status]}`} aria-hidden />
      </span>
      <span className="truncate text-base font-semibold">{title}</span>
      <span className="truncate text-xs text-muted-foreground">{caption}</span>
    </button>
  );
}
