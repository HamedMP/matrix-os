import { useEffect, useState } from "react";
import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitCard } from "./RabbitCard.js";
import { RabbitsEmptyState } from "./RabbitsEmptyState.js";
import type { RabbitMenuActions } from "./rabbit-menu-model.js";
import type { RabbitSlice } from "./use-rabbits.js";

const SKELETON_DELAY_MS = 150;
type GalleryRabbit = RabbitSummary & { computerId: string };

function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) { setShown(false); return; }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return shown;
}

function useNow(intervalMs = 15_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

interface CardActions {
  onOpen?: (rabbit: RabbitSummary) => void;
  onIntent?: (rabbit: RabbitSummary) => void;
  menu?: RabbitMenuActions;
}

function RabbitGrid({ rabbits, staleIds, now, actions }: { rabbits: readonly GalleryRabbit[]; staleIds: ReadonlySet<string>; now: Date; actions: CardActions }) {
  return (
    <div className="matrix-rabbits-grid">
      {rabbits.map((rabbit) => <RabbitCard key={`${rabbit.computerId}:${rabbit.rabbitId}`} rabbit={rabbit} now={now}
        stale={staleIds.has(rabbit.computerId)} onOpen={actions.onOpen} onIntent={actions.onIntent} menu={actions.menu} />)}
    </div>
  );
}

/** One notice per unreachable computer; the rest of the gallery keeps rendering. */
function ComputerNotices({ slices, onRetry }: { slices: readonly RabbitSlice[]; onRetry: () => void }) {
  return <>{slices.filter((slice) => slice.stale || slice.state === "error").map((slice) => (
    <div key={slice.computerId} className="matrix-rabbits-stale" role="status">
      {slice.stale ? `${slice.label} isn't responding. Showing its rabbits from earlier.` : `${slice.label} isn't responding.`}
      <button type="button" onClick={onRetry}>Retry</button>
    </div>
  ))}</>;
}

function GalleryHeader({ personal, org, ready, onNewRabbit, onRelationships, onRoutine }: {
  personal: number; org: number; ready: boolean; onNewRabbit?: () => void; onRelationships?: () => void; onRoutine?: () => void;
}) {
  return (
    <header className="matrix-rabbits-header">
      <h1>Your rabbits</h1>
      {ready ? <span className="matrix-rabbits-count">
        {personal} {personal === 1 ? "rabbit" : "rabbits"}{org ? ` · ${org} org rabbits` : ""}
      </span> : null}
      <span className="matrix-rabbits-header-spacer" />
      {onRoutine ? <button type="button" className="matrix-rabbit-back" onClick={onRoutine}>Daily routine</button> : null}
      {onRelationships ? <button type="button" className="matrix-rabbit-back" onClick={onRelationships}>Relationships</button> : null}
      {onNewRabbit ? <button type="button" className="matrix-rabbits-primary" onClick={onNewRabbit}>New rabbit</button> : null}
    </header>
  );
}

/** R.1 gallery. Also rendered by the Agents page Rabbits tab (3d.1). */
export function RabbitGallery({ slices, rabbits, onRetry, onOpen, onIntent, onNewRabbit, menu, onRelationships, onRoutine }: {
  slices: readonly RabbitSlice[];
  rabbits: readonly GalleryRabbit[];
  onRetry: () => void;
  onNewRabbit?: () => void;
  onRelationships?: () => void;
  onRoutine?: () => void;
} & CardActions) {
  const now = useNow();
  const loading = slices.length > 0 && slices.every((slice) => slice.state === "loading");
  const showSkeleton = useDelayedFlag(loading, SKELETON_DELAY_MS);
  const failed = slices.length > 0 && slices.every((slice) => slice.state === "error");
  const staleIds = new Set(slices.filter((slice) => slice.stale).map((slice) => slice.computerId));
  const personal = rabbits.filter((rabbit) => rabbit.scope === "personal");
  const org = rabbits.filter((rabbit) => rabbit.scope === "org");
  const actions = { onOpen, onIntent, menu };

  let body;
  if (loading) {
    body = showSkeleton ? <div className="matrix-rabbits-grid" aria-busy="true" aria-label="Loading rabbits">
      {[0, 1, 2].map((index) => <div key={index} className="matrix-rabbit-card matrix-rabbit-card-skeleton" />)}
    </div> : null;
  } else if (failed) {
    body = <div className="matrix-rabbits-error" role="alert"><p>Rabbits couldn't load.</p><button type="button" onClick={onRetry}>Retry</button></div>;
  } else {
    body = <>
      <ComputerNotices slices={slices} onRetry={onRetry} />
      <RabbitGrid rabbits={personal} staleIds={staleIds} now={now} actions={actions} />
      {personal.every((rabbit) => rabbit.isMatrixRabbit) ? <RabbitsEmptyState onNewRabbit={onNewRabbit} /> : null}
      {org.length ? <><h2 className="matrix-rabbits-section">Org rabbits</h2><RabbitGrid rabbits={org} staleIds={staleIds} now={now} actions={actions} /></> : null}
    </>;
  }
  return (
    <div className="matrix-rabbits-gallery">
      <GalleryHeader personal={personal.length} org={org.length} ready={!loading && !failed} onNewRabbit={onNewRabbit} onRelationships={onRelationships} onRoutine={onRoutine} />
      {body}
    </div>
  );
}
