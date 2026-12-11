import { Bug, CircleCheck, Hammer, Search } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { BookOpen, GitPullRequest, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../../Button.js";
import { STUDIO_NEW_CHAT_STARTERS } from "./studio-starters.js";

const STARTERS = [
  { label: "Explore and understand code", icon: Search, tone: "var(--success)" },
  { label: "Build a new feature, app, or tool", icon: Hammer, tone: "var(--info)" },
  { label: "Review code and suggest changes", icon: CircleCheck, tone: "var(--success)" },
  { label: "Fix issues and failures", icon: Bug, tone: "var(--warning)" },
] as const;

const STUDIO_STARTER_ICONS = {
  "Fix failing tests": Wrench,
  "Explain this repo": BookOpen,
  "Review my last PR": GitPullRequest,
} as const;

function StudioStarterChips({ onSelect }: { onSelect: (prompt: string) => void }) {
  return (
    <div className="mt-[14px] flex flex-wrap justify-center gap-2" data-slot="chat-studio-starters">
      {STUDIO_NEW_CHAT_STARTERS.map((label) => {
        const Icon = STUDIO_STARTER_ICONS[label];
        return <Button key={label} tone="studio" variant="outline" size="sm" onClick={() => onSelect(label)}>
          <Icon size={12} aria-hidden />{label}
        </Button>;
      })}
    </div>
  );
}

/** The four new-Chat starter prompts shared by Web and Electron Desktop. */
export function ChatStarterCards({
  layout = "responsive",
  density = "regular",
  onSelect,
}: {
  layout?: "responsive" | "two-by-two";
  density?: "regular" | "compact";
  onSelect: (prompt: string) => void;
}) {
  // Slim rows, so all four fit a small Chat window without scrolling.
  const compact = density === "compact";
  const columns = compact
    ? "grid-cols-1"
    : `grid-cols-2 ${layout === "responsive" ? "sm:grid-cols-4" : "@min-[34rem]/chat-home:grid-cols-4"}`;
  return (
    <div className={`grid ${compact ? "gap-2" : "gap-3"} ${columns}`} data-slot="chat-starter-cards">
      {STARTERS.map(({ label, icon, tone }) => (
        <button
          key={label}
          type="button"
          aria-label={label}
          onClick={() => onSelect(label)}
          className={`flex ${compact ? "flex-row items-center gap-2.5" : "flex-col items-start gap-3"} rounded-xl border text-left outline-none transition-colors hover:bg-[var(--bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--composer-focus,var(--accent))] ${compact ? "min-h-10 px-2.5 py-1.5" : "min-h-[120px] p-[15px]"}`}
          style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}
        >
          <span className={`flex ${compact ? "size-6 rounded-[6px]" : "size-[30px] rounded-[8px]"} shrink-0 items-center justify-center`} style={{ background: `color-mix(in srgb, ${tone} 12%, var(--bg-surface))`, color: tone }}>
            <HugeiconsIcon icon={icon} size={compact ? 14 : 16} strokeWidth={1.5} aria-hidden />
          </span>
          <span className="min-w-0 text-[14px] font-medium leading-[18px]" style={{ color: "var(--text-primary)" }}>
            {label}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * New-Chat screen shared by Web and Electron Desktop: the welcome and starter
 * cards scroll above, and the composer stays in the 808px column below. Hosts
 * pass their own logo and onboarding wrapper, and may replace the area above
 * the composer (`body`) without remounting the composer and its draft state.
 */
export function ChatNewChatContent({ logo, layout, composer, inProject = false, wrapHero = (children) => children, onSelect, body, studio }: {
  logo: ReactNode;
  studio?: import("./studio-starters.js").ChatNewChatStudio;
  /** A Project's new-Chat draft; hosts and tests find its scroll area by this slot. */
  inProject?: boolean;
  layout: "narrow" | "wide";
  composer: ReactNode;
  wrapHero?: (children: ReactNode) => ReactNode;
  onSelect: (prompt: string) => void;
  body?: ReactNode;
}) {
  if (studio && !body) {
    return (
      // Figma 3b.2: the heading-composer-starters group sits ~48 px above the column's centre, not centred;
      // 96 px more padding below than above lifts the centred group by exactly that.
      <div data-slot="chat-new-chat-content" className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto pt-6 pb-[120px]">
        {/* The host's wrapHero may add rows beside the hero (connection recovery); they stay in this centred column. */}
        <div data-slot="chat-studio-hero" className="mx-auto mb-[34px] grid w-full max-w-[716px] justify-items-center gap-2 px-5 text-center">{wrapHero(
          // Figma 3b.2: 14 px from the heading to "or start a chat without a project", 34 px from there to the composer.
          <div className="grid w-full justify-items-center gap-[14px]">
            <h1 className="[font:var(--studio-text-display)] tracking-[var(--studio-text-display-tracking)] text-[var(--studio-text-primary)]">
              What should we build{studio.projectName ? ` in ${studio.projectName}` : ""}?
            </h1>
            {studio.projectName && studio.onStartWithoutProject ? (
              <button type="button" onClick={studio.onStartWithoutProject} className="[font:var(--studio-text-body)] tracking-[var(--studio-text-body-tracking)] text-[var(--studio-text-muted)] hover:underline">
                or start a chat without a project
              </button>
            ) : null}
          </div>,
        )}</div>
        {/* Same key in both layouts: a pending transcript replacing the hero never remounts the composer. */}
        <ChatComposerColumn key="composer" layout={layout} studio>{composer}{studio.contextRow}</ChatComposerColumn>
        <StudioStarterChips onSelect={onSelect} />
      </div>
    );
  }
  return (
    // The root scrolls (not the composer column) so a composer taller than a short phone
    // screen keeps Send reachable while the slash and mention menus above the card stay unclipped.
    <div data-slot="chat-new-chat-content" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {body ?? <div
        data-slot={inProject ? "chat-project-draft-scroll" : "chat-starter-scroll"}
        className={`flex min-h-0 flex-1 items-start justify-center overflow-y-auto ${layout === "narrow" ? "px-3 py-3" : "px-5 pt-8 pb-[53px]"}`}
        style={{ scrollbarGutter: "stable both-edges" }}
      >
        <div data-slot="chat-starter-stack" className="@container/chat-home my-auto w-full max-w-[716px]">
          {wrapHero(<>
            <div className={`grid justify-items-center text-center ${layout === "narrow" ? "mb-3 gap-3" : "mb-4 gap-4"}`}>
              <span className="flex size-11 items-center justify-center rounded-full" style={{ background: "var(--text-primary)", color: "var(--bg-surface)" }}>
                {logo}
              </span>
              <h1 className="text-[26px] font-medium leading-[31px]" style={{ color: "var(--text-primary)", fontFamily: "var(--font-heading)" }}>
                What should we build today?
              </h1>
              <p className="text-[15px] leading-[22px]" style={{ color: "var(--text-tertiary)" }}>I’m Matrix. What should I start on?</p>
            </div>
            <ChatStarterCards layout="two-by-two" density={layout === "narrow" ? "compact" : "regular"} onSelect={onSelect} />
          </>)}
        </div>
      </div>}
      <ChatComposerColumn key="composer" layout={layout}>{composer}</ChatComposerColumn>
    </div>
  );
}

/** The 808px column Electron Desktop and Web Chat put the composer in. */
export function ChatComposerColumn({ layout, children, studio = false }: { layout: "narrow" | "wide"; children: ReactNode; studio?: boolean }) {
  return (
    <div data-chat-composer-area={studio ? "" : undefined} className={`mx-auto w-full shrink-0 ${studio ? "max-w-[752px] px-4" : `max-w-[808px] ${layout === "narrow" ? "px-3 pb-3" : "px-6 pb-5"}`}`}>
      {children}
    </div>
  );
}
