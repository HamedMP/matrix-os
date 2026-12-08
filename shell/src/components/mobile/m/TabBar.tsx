import { BrainGlyph, InboxGlyph, MoreGlyph, RabbitGlyph, StudioGlyph, type MobileIcon } from "./icons";
import { formatBadgeCount } from "@matrix-os/contracts/mobile";

import type { WebMobileTab } from "@/stores/mobile-shell-store";

const TABS: { id: WebMobileTab; label: string; Icon: MobileIcon }[] = [
  { id: "studio", label: "Studio", Icon: StudioGlyph },
  { id: "inbox", label: "Inbox", Icon: InboxGlyph },
  { id: "rabbits", label: "Rabbits", Icon: RabbitGlyph },
  { id: "brain", label: "Brain", Icon: BrainGlyph },
  { id: "more", label: "More", Icon: MoreGlyph },
];

/** Web twin of M/Tab bar `3210:190920`. */
export function WebMobileTabBar({ active, inboxCount, onSelect }: { active: WebMobileTab; inboxCount: number; onSelect: (tab: WebMobileTab) => void }) {
  return (
    <nav role="tablist" aria-label="Studio" className="flex shrink-0 border-t border-border bg-background pb-[env(safe-area-inset-bottom)]">
      {TABS.map(({ id, label, Icon }) => {
        const selected = id === active;
        const badge = id === "inbox" ? formatBadgeCount(inboxCount) : "";
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={badge ? `${label}, ${badge} need you` : label}
            onClick={() => onSelect(id)}
            className={`relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] ${selected ? "text-foreground" : "text-muted-foreground"}`}
          >
            <span className="relative">
              <Icon className="size-6" aria-hidden />
              {badge ? (
                <span data-testid={`web-tab-badge-${id}`} className="absolute -right-2 -top-1 min-w-[18px] rounded-full border-2 border-background bg-orange-600 px-1 text-[10px] font-semibold leading-[14px] text-white">
                  {badge}
                </span>
              ) : null}
            </span>
            {label}
          </button>
        );
      })}
    </nav>
  );
}
