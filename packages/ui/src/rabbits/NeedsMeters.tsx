import type { CSSProperties } from "react";
import { mascotBadge } from "@matrix-os/brand";
import { RABBIT_NEED_KINDS, rabbitNeedsBar, type RabbitNeedKind, type RabbitNeedMeter, type RabbitNeeds } from "@matrix-os/contracts/rabbits";

const NEED_LABEL: Record<RabbitNeedKind, string> = { information: "Information", permissions: "Permissions", budget: "Budget", access: "Access" };
const NOTE_LABEL = { no_daily_limit: "No daily limit", not_measured: "Not measured yet", nothing_connected: "Nothing connected yet" } as const;

function valueText(kind: RabbitNeedKind, meter: RabbitNeedMeter): string {
  if (meter.value === null) return `${NEED_LABEL[kind]}: ${meter.note ? NOTE_LABEL[meter.note] : "Not measured yet"}`;
  return `${NEED_LABEL[kind]} ${meter.value}%${meter.blocking ? ", blocking" : ""}`;
}

function Track({ meter }: { meter: RabbitNeedMeter }) {
  const style = { width: `${meter.value ?? 0}%`, ...(meter.blocking ? { "--rabbit-tone": mascotBadge.needs_you } : {}) } as CSSProperties;
  // R.2 draws a running-low meter (under 30%) in the warning tone even before it blocks.
  const low = !meter.blocking && meter.value !== null && meter.value < 30;
  return <span className="matrix-rabbit-needs-track" aria-hidden="true"><span className="matrix-rabbit-needs-fill" data-blocking={meter.blocking || undefined} data-low={low || undefined} style={style} /></span>;
}

/** The card's single Needs bar (FR-2): the lowest meter, blocking first, read as text. */
export function NeedsBar({ needs }: { needs: RabbitNeeds | undefined }) {
  const bar = needs ? rabbitNeedsBar(needs) : null;
  if (!needs || !bar) {
    return (
      <div className="matrix-rabbit-needs" data-needs="unmeasured">
        <span className="matrix-rabbit-needs-label">Needs</span>
        <span className="matrix-rabbit-needs-value">Not measured yet</span>
        <span className="matrix-rabbit-needs-track" aria-hidden="true" />
      </div>
    );
  }
  const meter = needs[bar.kind];
  return (
    <div className="matrix-rabbit-needs">
      <meter className="matrix-rabbit-sr-only" aria-label="Needs" min={0} max={100} value={bar.value} aria-valuetext={`Needs: ${valueText(bar.kind, meter)}`} />
      <span className="matrix-rabbit-needs-label" aria-hidden="true">Needs</span>
      <span className="matrix-rabbit-needs-value">{bar.blocking ? `${NEED_LABEL[bar.kind]} · ` : ""}{bar.value}%</span>
      <Track meter={meter} />
    </div>
  );
}

/** One named meter; a null meter says why instead of showing a number. `plain` drops the "Needs you ·" prefix (R.10 card). */
export function NeedMeter({ kind, meter, plain = false }: { kind: RabbitNeedKind; meter: RabbitNeedMeter; plain?: boolean }) {
  if (meter.value === null) {
    return (
      <div className="matrix-rabbit-needs">
        <span className="matrix-rabbit-needs-label">{NEED_LABEL[kind]}</span>
        <span className="matrix-rabbit-needs-value">{meter.note ? NOTE_LABEL[meter.note] : "Not measured yet"}</span>
        <span className="matrix-rabbit-needs-track" aria-hidden="true" />
      </div>
    );
  }
  return (
    <div className="matrix-rabbit-needs" data-blocking={meter.blocking || undefined}>
      <meter className="matrix-rabbit-sr-only" aria-label={NEED_LABEL[kind]} min={0} max={100} value={meter.value} aria-valuetext={valueText(kind, meter)} />
      <span className="matrix-rabbit-needs-label" aria-hidden="true">{NEED_LABEL[kind]}</span>
      <span className="matrix-rabbit-needs-value">{meter.blocking && !plain ? "Needs you · " : ""}{meter.value}%</span>
      <Track meter={meter} />
    </div>
  );
}

/** R.2 four meters (FR-14). */
export function NeedsMeters({ needs }: { needs: RabbitNeeds | undefined }) {
  if (!needs) return <p className="matrix-rabbit-empty-line">Not measured yet.</p>;
  return (
    <div className="matrix-rabbit-meters">
      {RABBIT_NEED_KINDS.map((kind) => <NeedMeter key={kind} kind={kind} meter={needs[kind]} />)}
    </div>
  );
}
