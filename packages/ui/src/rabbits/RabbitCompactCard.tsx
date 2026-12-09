import { useState, type CSSProperties } from "react";
import { Receipt } from "lucide-react";
import { isRabbitStatusStale, type RabbitSummary } from "@matrix-os/contracts/rabbits";
import { mascotBadge } from "@matrix-os/brand";
import { RabbitAvatar } from "./RabbitAvatar.js";
import { RabbitMenu } from "./RabbitMenu.js";
import { RabbitStatusDot } from "./RabbitStatePill.js";
import type { RabbitMenuActions } from "./rabbit-menu-model.js";
import { RABBIT_STATE_LABEL, formatRabbitToday, rabbitStatusDetail } from "./rabbit-format.js";

/**
 * 3d.1 compact card for the Agents Rabbits tab (live Figma 3043:6398): avatar, name, where it lives, its career, a
 * Needs you pill or status dot, and a footer with what is happening now or today's spend.
 */
export function RabbitCompactCard({ rabbit, now, stale = false, onOpen, menu }: {
  rabbit: RabbitSummary;
  now: Date;
  stale?: boolean;
  onOpen?: (rabbit: RabbitSummary) => void;
  menu?: RabbitMenuActions;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const isStale = stale || isRabbitStatusStale(rabbit.status.asOf, now);
  const needsYou = rabbit.status.state === "needs_you";
  const detail = rabbitStatusDetail(rabbit.status, now);
  const label = `${rabbit.name}, ${rabbit.career}, ${RABBIT_STATE_LABEL[rabbit.status.state]}${isStale ? ", status may be out of date" : ""}`;
  return (
    <article className="matrix-rabbit-compact" data-state={rabbit.status.state} data-stale={isStale || undefined}
      onContextMenu={menu ? (event) => { event.preventDefault(); setMenuOpen(true); } : undefined}
      onKeyDown={menu ? (event) => { if (event.key === "F10" && event.shiftKey) { event.preventDefault(); setMenuOpen(true); } } : undefined}>
      <button type="button" className="matrix-rabbit-card-open" aria-label={label} disabled={!onOpen} onClick={() => onOpen?.(rabbit)} />
      <header>
        <RabbitAvatar look={rabbit.look} size={28} />
        <div className="matrix-rabbit-compact-title">
          <span className="matrix-rabbit-card-name">{rabbit.name}</span>
          <span className="matrix-rabbit-caption">{rabbit.home.label}</span>
        </div>
        {needsYou ? <span className="matrix-rabbit-pill" style={{ "--rabbit-tone": mascotBadge.needs_you } as CSSProperties}>Needs you</span>
          : <RabbitStatusDot status={rabbit.status} />}
        {menu ? <RabbitMenu rabbit={rabbit} actions={menu} open={menuOpen} onOpenChange={setMenuOpen} /> : null}
      </header>
      <p className="matrix-rabbit-compact-career">{rabbit.career}</p>
      <footer>
        <Receipt aria-hidden="true" size={12} />
        <span>{detail ?? `Today ${formatRabbitToday(rabbit.today)}`}</span>
      </footer>
    </article>
  );
}
