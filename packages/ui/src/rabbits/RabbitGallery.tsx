import { useContext, useEffect, useState, type ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Ellipsis, LayoutGrid, Plus } from "lucide-react";
import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { Button } from "../Button.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { RabbitCard } from "./RabbitCard.js";
import { RabbitCompactCard } from "./RabbitCompactCard.js";
import { RabbitsEmptyState } from "./RabbitsEmptyState.js";
import type { RabbitMenuActions } from "./rabbit-menu-model.js";
import type { RabbitSlice } from "./use-rabbits.js";
import { RabbitStudioPresentation } from "./studio-rabbit-navigation.js";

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

function RabbitGrid({ rabbits, staleIds, now, actions, compact }: {
  rabbits: readonly GalleryRabbit[]; staleIds: ReadonlySet<string>; now: Date; actions: CardActions; compact: boolean;
}) {
  return (
    <div className={compact ? "matrix-rabbits-grid matrix-rabbits-grid-compact" : "matrix-rabbits-grid"}>
      {rabbits.map((rabbit) => compact
        ? <RabbitCompactCard key={`${rabbit.computerId}:${rabbit.rabbitId}`} rabbit={rabbit} now={now}
          stale={staleIds.has(rabbit.computerId)} onOpen={actions.onOpen} menu={actions.menu} />
        : <RabbitCard key={`${rabbit.computerId}:${rabbit.rabbitId}`} rabbit={rabbit} now={now}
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

interface GalleryActions {
  onNewRabbit?: () => void;
  onTemplates?: () => void;
  onRelationships?: () => void;
  onRoutine?: () => void;
  onWorld?: () => void;
}

function GalleryHeader({ personal, org, ready, onNewRabbit, onTemplates, onRelationships, onRoutine, onWorld }: {
  personal: number; org: number; ready: boolean;
} & GalleryActions) {
  const studio = useContext(RabbitStudioPresentation);
  return (
    <header className="matrix-rabbits-header">
      <h1>Your rabbits</h1>
      {ready ? <span className="matrix-rabbits-count">
        {personal} {personal === 1 ? "rabbit" : "rabbits"}{org ? ` · ${org} org rabbits` : ""}
      </span> : null}
      <span className="matrix-rabbits-header-spacer" />
      {onRoutine || onRelationships || onWorld ? <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          {studio ? <IconButton icon={Ellipsis} label="Rabbit views" />
            : <Button size="sm" variant="ghost" aria-label="Rabbit views"><Ellipsis size={15} aria-hidden="true" /></Button>}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="matrix-rabbit-menu" data-rabbits-studio={studio || undefined} sideOffset={4} align="end">
            {onRoutine ? <DropdownMenu.Item className="matrix-rabbit-menu-item" onSelect={onRoutine}>Daily routine</DropdownMenu.Item> : null}
            {onRelationships ? <DropdownMenu.Item className="matrix-rabbit-menu-item" onSelect={onRelationships}>Relationships</DropdownMenu.Item> : null}
            {onWorld ? <DropdownMenu.Item className="matrix-rabbit-menu-item" onSelect={onWorld}>World</DropdownMenu.Item> : null}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root> : null}
      {onTemplates ? <Button size="sm" variant="secondary" tone={studio ? "studio" : undefined} onClick={onTemplates}><LayoutGrid size={13} aria-hidden="true" />Templates</Button> : null}
      {onNewRabbit ? <Button size="sm" tone={studio ? "studio" : undefined} onClick={onNewRabbit}><Plus size={14} aria-hidden="true" />New rabbit</Button> : null}
    </header>
  );
}

/**
 * R.1 gallery. `compact` is the Agents page Rabbits tab (3d.1): compact cards under the host's own header, then the
 * host-supplied template strip.
 */
export function RabbitGallery({ slices, rabbits, onRetry, onOpen, onIntent, menu, compact = false, templateStrip, ...galleryActions }: {
  slices: readonly RabbitSlice[];
  rabbits: readonly GalleryRabbit[];
  onRetry: () => void;
  compact?: boolean;
  templateStrip?: ReactNode;
} & CardActions & GalleryActions) {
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
      <RabbitGrid rabbits={personal} staleIds={staleIds} now={now} actions={actions} compact={compact} />
      {rabbits.length === 0 ? <RabbitsEmptyState onNewRabbit={galleryActions.onNewRabbit} /> : null}
      {org.length ? <><h2 className="matrix-rabbits-section">Org rabbits</h2><RabbitGrid rabbits={org} staleIds={staleIds} now={now} actions={actions} compact={compact} /></> : null}
      {templateStrip}
    </>;
  }
  return (
    <div className="matrix-rabbits-gallery" data-compact={compact || undefined}>
      {compact ? null : <GalleryHeader personal={personal.length} org={org.length} ready={!loading && !failed} {...galleryActions} />}
      <div className="matrix-rabbits-gallery-body">{body}</div>
    </div>
  );
}
