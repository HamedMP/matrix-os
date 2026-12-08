import { useRef, useState } from "react";
import { RabbitMenu } from "./RabbitMenu.js";
import type { RabbitMenuActions } from "./rabbit-menu-model.js";
import { isRabbitStatusStale, type RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "./RabbitAvatar.js";
import { RabbitStatePill } from "./RabbitStatePill.js";
import { RABBIT_STATE_LABEL, formatRabbitToday } from "./rabbit-format.js";
import { avatarStatusFor } from "./rabbit-presentation.js";

/** R.1 card: avatar, name, role line, status pill, computer chip, today's cost and the Needs bar. */
export function RabbitCard({ rabbit, now, stale = false, onOpen, onIntent, menu }: {
  rabbit: RabbitSummary;
  now: Date;
  stale?: boolean;
  onOpen?: (rabbit: RabbitSummary) => void;
  /** Hover or focus intent (150 ms) to prefetch the profile. */
  onIntent?: (rabbit: RabbitSummary) => void;
  menu?: RabbitMenuActions;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const isStale = stale || isRabbitStatusStale(rabbit.status.asOf, now);
  const intentTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const startIntent = () => {
    if (!onIntent) return;
    clearTimeout(intentTimer.current);
    intentTimer.current = setTimeout(() => onIntent(rabbit), 150);
  };
  const cancelIntent = () => clearTimeout(intentTimer.current);
  const label = `${rabbit.name}, ${rabbit.career}, ${RABBIT_STATE_LABEL[rabbit.status.state]}${isStale ? ", status may be out of date" : ""}`;
  return (
    <article className="matrix-rabbit-card" data-state={rabbit.status.state} data-stale={isStale || undefined}
      onContextMenu={menu ? (event) => { event.preventDefault(); setMenuOpen(true); } : undefined}
      onKeyDown={menu ? (event) => { if (event.key === "F10" && event.shiftKey) { event.preventDefault(); setMenuOpen(true); } } : undefined}>
      <button type="button" className="matrix-rabbit-card-open" aria-label={label} disabled={!onOpen}
        onClick={() => onOpen?.(rabbit)} onPointerEnter={startIntent} onPointerLeave={cancelIntent} onFocus={startIntent} onBlur={cancelIntent} />
      <header className="matrix-rabbit-card-head">
        <RabbitAvatar look={rabbit.look} status={avatarStatusFor(rabbit.status.state)} size={48} />
        <div className="matrix-rabbit-card-title">
          <span className="matrix-rabbit-card-name">{rabbit.name}</span>
          <span className="matrix-rabbit-card-role">{rabbit.isMatrixRabbit ? `${rabbit.career} · everywhere` : rabbit.career}</span>
        </div>
        <RabbitStatePill status={rabbit.status} now={now} />
        {menu ? <RabbitMenu rabbit={rabbit} actions={menu} open={menuOpen} onOpenChange={setMenuOpen} /> : null}
      </header>
      <div className="matrix-rabbit-card-meta">
        <span className="matrix-rabbit-chip" data-kind={rabbit.home.kind}>
          <span className="matrix-rabbit-chip-dot" data-online={!isStale || undefined} aria-hidden="true" />
          {rabbit.home.label}
        </span>
        <span className="matrix-rabbit-card-today">Today {formatRabbitToday(rabbit.today)}</span>
      </div>
      {/* A5 replaces this with a real <meter> once needs are derived; until then there is no value to claim. */}
      <div className="matrix-rabbit-needs" data-needs="unmeasured">
        <span className="matrix-rabbit-needs-label">Needs</span>
        <span className="matrix-rabbit-needs-value">Not measured yet</span>
        <span className="matrix-rabbit-needs-track" aria-hidden="true" />
      </div>
    </article>
  );
}
