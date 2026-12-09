import { useEffect, useRef, type CSSProperties } from "react";
import { mascotBadge } from "@matrix-os/brand";
import type { RabbitNeedKind, RabbitProfile } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "./RabbitAvatar.js";
import { NeedMeter } from "./NeedsMeters.js";
import { NeedsYouFix, NeedsYouReason } from "./NeedsYouCard.js";
import type { NeedsYouState } from "./use-needs-you.js";

/**
 * R.10 "Medic needs you" (live Figma 3157:106538): opening a rabbit that is waiting on its owner centres one card with
 * what it needs, the meter it drains and the one-click answers. Escape or a click beside the card sets it aside for the
 * profile, which keeps the same answers in its Needs you list.
 */
export function NeedsYouFocus({ profile, needs, onOpenChat, onDismiss }: {
  profile: RabbitProfile;
  needs: NeedsYouState;
  onOpenChat?: (chatId: string) => void;
  onDismiss: () => void;
}) {
  const card = useRef<HTMLElement>(null);
  useEffect(() => { card.current?.focus({ preventScroll: true }); }, []);
  const items = needs.items ?? [];
  const kinds = [...new Set(items.map((item) => item.need).filter((kind): kind is RabbitNeedKind => kind !== null))];
  const subtitle = [profile.career, profile.home.label].filter(Boolean).join(" · ");
  return (
    <div className="matrix-rabbit-needs-focus"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onDismiss(); }}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onDismiss(); } }}>
      <section ref={card} tabIndex={-1} className="matrix-rabbit-needs-focus-card" aria-labelledby="rabbit-needs-focus">
        <header>
          <RabbitAvatar look={profile.look} size={56} />
          <div>
            <h2 id="rabbit-needs-focus">{profile.name} needs you</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <span className="matrix-rabbit-pill" data-state="needs_you" style={{ "--rabbit-tone": mascotBadge.needs_you } as CSSProperties}>Needs you</span>
        </header>
        {profile.needs && kinds.length > 0 ? (
          <div className="matrix-rabbit-meters">
            {kinds.map((kind) => <NeedMeter key={kind} kind={kind} meter={profile.needs![kind]} plain />)}
          </div>
        ) : null}
        {needs.error ? <p className="matrix-rabbit-empty-line" role="alert">{needs.error}</p> : null}
        <ul>
          {items.map((item) => (
            <li key={item.itemId}>
              <NeedsYouReason item={item} />
              <NeedsYouFix item={item} needs={needs} profileRevision={profile.revision} onOpenChat={onOpenChat}
                aside={item.fix.kind === "approve" && item.fix.review ? "Also waiting in its chat" : undefined} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
