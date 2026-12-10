import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Share2, CloudOff, Lock, Inbox as InboxIcon, Clock } from "lucide-react";
import { Button } from "../../Button.js";
import { SectionLoading } from "../../studio-section/SectionStates.js";
import { registerTabSurface, tabSurfaces, type TabSurfaceProps } from "../registry/registries.js";
import { EmptyState } from "./EmptyState.js";
import { createStudioSharedReauthorize, type StudioSharedAccess, type StudioSharedHost } from "./shared-access.js";
import { STUDIO_SHARED_PATH, studioSharedLocator, studioSharedLocatorKey, type StudioSharedLocator } from "./shared-open.js";

/** Hosts provide it around their tab panels; the registered surface only receives tab props. */
export const StudioSharedContext = createContext<StudioSharedHost | null>(null);

/** Manual Retry attempts per item while its owner's computer is offline; there is no automatic retry. */
export const STUDIO_SHARED_MAX_RETRIES = 3;

const KIND_NOUN: Record<StudioSharedLocator["kind"], string> = { chat: "chat", terminal: "terminal", project: "project", folder: "folder", file: "file" };

/** Until a kind has its native Studio view (WS-5, WS-1, fid-team), the "ok" state says so. */
export function StudioSharedComingSoon({ locator }: { locator: StudioSharedLocator }) {
  return <EmptyState icon={Share2} title={`Opening shared ${KIND_NOUN[locator.kind]}s in Studio is coming`} description="You have access. This kind of shared item gets its Studio view soon." />;
}

/** The hosts' default per-kind view until WS-5, WS-1 and fid-team supply theirs. Stable, so host values stay memoized. */
export const renderStudioSharedPlaceholder: NonNullable<StudioSharedHost["renderShared"]> = (_access, locator) => <StudioSharedComingSoon locator={locator} />;

const pendingUntilAborted = (signal: AbortSignal) => new Promise<StudioSharedAccess>((resolve) => {
  const settle = () => resolve({ status: "unavailable", reason: "offline" });
  if (signal.aborted) settle();
  else signal.addEventListener("abort", settle, { once: true });
});

/**
 * The host value both hosts memoize: `readScope` is the adapter's exact owner read (null until the host's collaboration
 * client exists; checks then wait until it does), `organizationId` the live selected organization.
 */
export function useStudioSharedHost({ readScope, organizationId, organizationReady = true, close, renderShared, renderInvitation, subscribe }: {
  readScope: ((scopeId: string, signal: AbortSignal) => Promise<unknown>) | null;
  organizationId: string | null;
  /** False while the host's membership is loading. */
  organizationReady?: boolean;
  close?: (tabId: string) => void;
} & Pick<StudioSharedHost, "renderShared" | "renderInvitation" | "subscribe">): StudioSharedHost {
  const closeRef = useRef(close);
  useEffect(() => { closeRef.current = close; }, [close]);
  const reauthorize = useMemo<StudioSharedHost["reauthorize"]>(
    () => (readScope ? createStudioSharedReauthorize(readScope) : (_locator, { signal }) => pendingUntilAborted(signal)),
    [readScope],
  );
  return useMemo(() => ({
    reauthorize,
    activeOrganizationId: () => organizationId,
    organizationReady: () => organizationReady,
    close: (tabId: string) => closeRef.current?.(tabId),
    ...(renderShared ? { renderShared } : {}),
    ...(renderInvitation ? { renderInvitation } : {}),
    ...(subscribe ? { subscribe } : {}),
  }), [reauthorize, organizationId, organizationReady, renderShared, renderInvitation, subscribe]);
}

function formatLastSeen(iso: string): string | null {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** One item's authorization and view; keyed by locator, so nothing survives a change of item. */
function SharedItem({ host, locator: initial, tabId }: { host: StudioSharedHost; locator: StudioSharedLocator; tabId?: string }) {
  // Fixed for this mount (the parent keys it by locator); Web hands a fresh ref object on every render.
  const [locator] = useState(initial);
  const ready = host.organizationReady?.() ?? true;
  const organizationId = ready ? host.activeOrganizationId() : null;
  const { reauthorize, subscribe } = host;
  // The authority floor: the tab's generation, raised in memory by each verified answer, never lowered.
  const floor = useRef(locator.authorityGeneration);
  const lastSeen = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [retries, setRetries] = useState(0);
  const [revoked, setRevoked] = useState(false);
  const [answer, setAnswer] = useState<{ request: string; access: StudioSharedAccess } | null>(null);
  const request = `${organizationId ?? ""}|${attempt}`;

  useEffect(() => {
    if (revoked || !organizationId) return;
    const controller = new AbortController();
    void reauthorize({ ...locator, authorityGeneration: floor.current }, { organizationId, signal: controller.signal })
      .catch((): StudioSharedAccess => ({ status: "unavailable", reason: "offline" }))
      .then((access) => {
        if (controller.signal.aborted) return;
        let next = access;
        if (access.status === "ok") {
          if (access.generation < floor.current) next = { status: "unavailable", reason: "stale" };
          else {
            floor.current = access.generation;
            lastSeen.current = new Date().toISOString();
            setRetries(0);
          }
        }
        if (next.status === "unavailable" && next.reason === "revoked") setRevoked(true);
        setAnswer({ request, access: next });
      });
    return () => controller.abort();
  }, [reauthorize, locator, organizationId, revoked, request]);

  useEffect(() => (subscribe ? subscribe(locator, () => setAttempt((value) => value + 1)) : undefined), [subscribe, locator]);

  const closeAction = host.close && tabId ? <Button tone="studio" variant="secondary" size="sm" onClick={() => host.close?.(tabId)}>Close</Button> : null;
  const unavailableState = (title: string, description: string, icon = Lock) => (
    <div className="st-shared ph-no-capture" data-availability="unavailable">
      <EmptyState icon={icon} title={title} description={description} actions={closeAction} />
    </div>
  );

  const checking = <div className="st-shared ph-no-capture" data-availability="checking"><SectionLoading slow label={`Opening shared ${KIND_NOUN[locator.kind]}`} /></div>;
  if (revoked) return unavailableState("You no longer have access", "The owner stopped sharing this with you, or changed who can see it.");
  if (!ready) return checking;
  if (!organizationId) return unavailableState("This shared item isn't available", "It may have been removed, or it belongs to another organization.");
  const access = answer?.request === request ? answer.access : null;
  if (!access) return checking;
  if (access.status === "ok") {
    const view: ReactNode = host.renderShared ? host.renderShared(access, { ...locator, authorityGeneration: access.generation }) : <StudioSharedComingSoon locator={locator} />;
    return <div className="st-shared ph-no-capture" data-availability="available">{view}</div>;
  }
  if (access.status === "pending") {
    return (
      <div className="st-shared ph-no-capture" data-availability="pending">
        {host.renderInvitation ? host.renderInvitation(access.preview, locator) : <EmptyState icon={InboxIcon} title="Waiting for you to accept" description="Accept the invitation in your Inbox to open this shared item." />}
      </div>
    );
  }
  if (access.reason === "offline") {
    const seen = access.lastSeen ?? lastSeen.current;
    const when = seen ? formatLastSeen(seen) : null;
    const canRetry = retries < STUDIO_SHARED_MAX_RETRIES;
    return (
      <div className="st-shared ph-no-capture" data-availability="offline">
        <EmptyState icon={seen ? Clock : CloudOff} title="The owner's computer is offline"
          description={`${when ? `Last available ${when}. ` : ""}${canRetry ? "It opens here when the computer is back." : "Try again later."}`}
          actions={<>
            {canRetry ? <Button tone="studio" variant="secondary" size="sm" onClick={() => { setRetries((value) => value + 1); setAttempt((value) => value + 1); }}>Retry</Button> : null}
            {closeAction}
          </>} />
      </div>
    );
  }
  return unavailableState("This shared item isn't available", "It may have been removed, or it belongs to another organization.");
}

/** The `__shared__` tab: re-authorizes its locator on every mount, organization change and invalidation. */
export function StudioSharedSurface({ tabId, tabRef }: Partial<TabSurfaceProps>) {
  const host = useContext(StudioSharedContext);
  const locator = studioSharedLocator(tabRef);
  if (!host) {
    return <EmptyState icon={Share2} title="Open this shared item in Studio" description="Items your team shares with you open in Studio, from Team › Shared with me." />;
  }
  if (!locator) {
    return (
      <div className="st-shared ph-no-capture" data-availability="unavailable">
        <EmptyState icon={Lock} title="This shared item isn't available" description="It may have been removed, or it belongs to another organization."
          actions={host.close && tabId ? <Button tone="studio" variant="secondary" size="sm" onClick={() => host.close?.(tabId)}>Close</Button> : null} />
      </div>
    );
  }
  // Keyed by the locator: a different item (Web reuses its one `__shared__` window) starts over with nothing carried.
  return <SharedItem key={studioSharedLocatorKey(locator)} host={host} locator={locator} {...(tabId ? { tabId } : {})} />;
}

/** Registers the shared-item tab surface (`__shared__`) on the Team rail. Idempotent. */
export function registerStudioSharedSurface(): void {
  if (tabSurfaces.get(`builtin:${STUDIO_SHARED_PATH}`)) return;
  registerTabSurface({ id: `builtin:${STUDIO_SHARED_PATH}`, kind: "builtin", path: STUDIO_SHARED_PATH, title: "Shared item", icon: Share2, railId: "team", component: StudioSharedSurface });
}
