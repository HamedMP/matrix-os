import { ChatGlyph, TerminalGlyph } from "./icons";
import type { SessionStatus, StudioSession } from "@matrix-os/contracts/mobile";

const WORD: Record<SessionStatus, string> = { working: "Working", needs_you: "Needs you", done: "Done", failed: "Failed", idle: "Idle", offline: "Offline" };
const DOT: Record<SessionStatus, string> = {
  working: "bg-amber-500", needs_you: "bg-orange-600", done: "bg-emerald-500", failed: "bg-red-600", idle: "bg-muted-foreground/50", offline: "bg-muted-foreground/50",
};

/** Web twin of M/Session row `3211:399`: status is a dot plus a word. */
export function WebSessionRow({ session, detail, dimmed, onOpen }: { session: StudioSession; detail: string; dimmed?: boolean; onOpen: () => void }) {
  const title = session.agent ? `${session.name} · ${session.agent}` : session.name;
  const Icon = session.kind === "chat" ? ChatGlyph : TerminalGlyph;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${title}, ${WORD[session.status]}, ${detail}`}
      data-testid={`web-session-row-${session.computerId}/${session.id}`}
      className={`flex min-h-[60px] w-full items-center gap-3 px-4 py-2 text-left ${dimmed ? "opacity-50" : ""}`}
    >
      <span className={`size-2 shrink-0 rounded-full ${DOT[session.status]}`} aria-hidden />
      <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 block text-base text-foreground">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{detail}</span>
      </span>
      <span className={`max-w-24 shrink-0 truncate text-xs ${session.status === "needs_you" ? "text-orange-600" : "text-muted-foreground"}`}>{WORD[session.status]}</span>
    </button>
  );
}
