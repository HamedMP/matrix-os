import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Share2, CloudOff, Lock, Inbox as InboxIcon, Clock } from "lucide-react";
import { Button } from "../../Button.js";
import { SectionLoading } from "../../studio-section/SectionStates.js";
import type { TabSurfaceProps } from "../registry/registries.js";
import { EmptyState } from "./EmptyState.js";
import { STUDIO_SHARED_MAX_RETRIES, StudioSharedContext, type StudioSharedAccess, type StudioSharedHost, type StudioSharedViewCallbacks } from "./shared-access.js";
import { studioSharedLocator, studioSharedLocatorKey, studioSharedRef, type StudioSharedLocator } from "./shared-open.js";

/** Spec 2789 §19 (ENG-767): the `{ kind: "shared" }` tab surface, fed by the host's StudioSharedContext. */

const KIND_NOUN: Record<StudioSharedLocator["kind"], string> = { chat: "chat", terminal: "terminal", project: "project", folder: "folder", file: "file" };
const UNAVAILABLE_TITLE = "This shared item isn't available";
const UNAVAILABLE_DESCRIPTION = "It may have been removed, or it belongs to another organization.";

/** Until a kind has its native Studio view (WS-5, WS-1, fid-team), the "ok" state says so. */
export function StudioSharedComingSoon({ locator }: { locator: StudioSharedLocator }) {
  return <EmptyState icon={Share2} title={`Opening shared ${KIND_NOUN[locator.kind]}s in Studio is coming`} description="You have access. This kind of shared item gets its Studio view soon." />;
}

function formatLastSeen(iso: string): string | null {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Counts the host's invalidations for this locator (directory or authority events); each bump re-authorizes. */
function useInvalidations(subscribe: StudioSharedHost["subscribe"], locator: StudioSharedLocator): number {
  const count = useRef(0);
  const subscribeStore = useCallback((onChange: () => void) => (
    subscribe ? subscribe(locator, () => { count.current += 1; onChange(); }) : () => undefined
  ), [subscribe, locator]);
  return useSyncExternalStore(subscribeStore, () => count.current, () => 0);
}

interface SharedAuthorization {
  ready: boolean;
  organizationId: string | null;
  revoked: boolean;
  /** The answer for the current request; null while checking. */
  access: StudioSharedAccess | null;
  lastSeen: string | null;
  canRetry: boolean;
  retry: () => void;
  /** A fresh check (the view reported its access ended); never counts against Retry. */
  recheck: () => void;
}

/** Re-authorizes on mount, on organization change, on invalidation and on Retry; never again once revoked. */
function useSharedAuthorization(host: StudioSharedHost, locator: StudioSharedLocator): SharedAuthorization {
  const ready = host.organizationReady?.() ?? true;
  const organizationId = ready ? host.activeOrganizationId() : null;
  const { reauthorize } = host;
  const invalidations = useInvalidations(host.subscribe, locator);
  // The authority floor: the tab's generation, raised in memory by each verified answer, never lowered.
  const floor = useRef(locator.authorityGeneration);
  const [lastSeen, setLastSeen] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [retries, setRetries] = useState(0);
  const [revoked, setRevoked] = useState(false);
  const [answer, setAnswer] = useState<{ request: string; access: StudioSharedAccess } | null>(null);
  const request = `${organizationId ?? ""}|${invalidations}|${attempt}`;
  // Stable, so the view callbacks built from it don't change on every render.
  const recheck = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    if (revoked || !organizationId) return;
    const controller = new AbortController();
    void reauthorize({ ...locator, authorityGeneration: floor.current }, { organizationId, signal: controller.signal })
      .catch((): StudioSharedAccess => ({ status: "unavailable", reason: "offline" }))
      .then((access) => {
        if (controller.signal.aborted) return;
        let next = access;
        if (access.status === "ok" && access.generation < floor.current) next = { status: "unavailable", reason: "stale" };
        else if (access.status === "ok") {
          floor.current = access.generation;
          setLastSeen(new Date().toISOString());
          setRetries(0);
        }
        if (next.status === "unavailable" && next.reason === "revoked") setRevoked(true);
        setAnswer({ request, access: next });
      });
    return () => controller.abort();
  }, [reauthorize, locator, organizationId, revoked, request]);

  return {
    ready, organizationId, revoked, lastSeen,
    access: answer?.request === request ? answer.access : null,
    canRetry: retries < STUDIO_SHARED_MAX_RETRIES,
    retry: () => { setRetries((value) => value + 1); setAttempt((value) => value + 1); },
    recheck,
  };
}

function Checking({ locator }: { locator: StudioSharedLocator }) {
  return <div className="st-shared ph-no-capture" data-availability="checking"><SectionLoading slow label={`Opening shared ${KIND_NOUN[locator.kind]}`} /></div>;
}

function Unavailable({ title = UNAVAILABLE_TITLE, description = UNAVAILABLE_DESCRIPTION, close }: { title?: string; description?: string; close: ReactNode }) {
  return <div className="st-shared ph-no-capture" data-availability="unavailable"><EmptyState icon={Lock} title={title} description={description} actions={close} /></div>;
}

function Offline({ lastSeen, canRetry, retry, close }: { lastSeen: string | null; canRetry: boolean; retry: () => void; close: ReactNode }) {
  const when = lastSeen ? formatLastSeen(lastSeen) : null;
  return (
    <div className="st-shared ph-no-capture" data-availability="offline">
      <EmptyState icon={when ? Clock : CloudOff} title="The owner's computer is offline"
        description={`${when ? `Last available ${when}. ` : ""}${canRetry ? "It opens here when the computer is back." : "Try again later."}`}
        actions={<>{canRetry ? <Button tone="studio" variant="secondary" size="sm" onClick={retry}>Retry</Button> : null}{close}</>} />
    </div>
  );
}

/**
 * The per-kind view's callbacks. ENG-570: reports a terminal view's bound incarnation to the host once it is valid for
 * the tab and new. WS-5: onUnavailable re-checks access (the view hides while it does).
 */
function useViewCallbacks(host: StudioSharedHost, tabId: string | undefined, locator: StudioSharedLocator, recheck: () => void): StudioSharedViewCallbacks {
  const { bindTerminalIncarnation } = host;
  return useMemo(() => ({
    onUnavailable: recheck,
    onTerminalBound: (incarnation: string) => {
      if (!tabId || !bindTerminalIncarnation || incarnation === locator.terminalIncarnation) return;
      if (!studioSharedRef({ ...locator, terminalIncarnation: incarnation })) return;
      bindTerminalIncarnation(tabId, incarnation);
    },
  }), [bindTerminalIncarnation, tabId, locator, recheck]);
}

/** One item's authorization and view; keyed by locator (incarnation aside), so nothing survives a change of item. */
function SharedItem({ host, tabId, locator: current, close }: { host: StudioSharedHost; tabId?: string; locator: StudioSharedLocator; close: ReactNode }) {
  // Fixed for this mount (the parent keys it by locator); Web hands a fresh ref object on every render. The terminal
  // incarnation is read live: binding one updates the tab's ref without re-authorizing.
  const [initial] = useState(current);
  const locator = useMemo<StudioSharedLocator>(() => {
    const { terminalIncarnation: _bound, ...rest } = initial;
    return current.terminalIncarnation === undefined ? rest : { ...rest, terminalIncarnation: current.terminalIncarnation };
  }, [initial, current.terminalIncarnation]);
  const auth = useSharedAuthorization(host, initial);
  const view = useViewCallbacks(host, tabId, locator, auth.recheck);
  if (auth.revoked) return <Unavailable title="You no longer have access" description="The owner stopped sharing this with you, or changed who can see it." close={close} />;
  if (!auth.ready) return <Checking locator={locator} />;
  if (!auth.organizationId) return <Unavailable close={close} />;
  const { access } = auth;
  if (!access) return <Checking locator={locator} />;
  if (access.status === "ok") {
    return <div className="st-shared ph-no-capture" data-availability="available">{host.renderShared ? host.renderShared(access, { ...locator, authorityGeneration: access.generation }, view) : <StudioSharedComingSoon locator={locator} />}</div>;
  }
  if (access.status === "pending") {
    return (
      <div className="st-shared ph-no-capture" data-availability="pending">
        {host.renderInvitation ? host.renderInvitation(access.preview, locator) : <EmptyState icon={InboxIcon} title="Waiting for you to accept" description="Accept the invitation in your Inbox to open this shared item." />}
      </div>
    );
  }
  if (access.reason === "offline") return <Offline lastSeen={access.lastSeen ?? auth.lastSeen} canRetry={auth.canRetry} retry={auth.retry} close={close} />;
  return <Unavailable close={close} />;
}

/** The `__shared__` tab: re-authorizes its locator on every mount, organization change and invalidation. */
export function StudioSharedSurface({ tabId, tabRef }: Partial<TabSurfaceProps>) {
  const host = useContext(StudioSharedContext);
  const locator = studioSharedLocator(tabRef);
  if (!host) {
    return <EmptyState icon={Share2} title="Open this shared item in Studio" description="Items your team shares with you open in Studio, from Team › Shared with me." />;
  }
  const close = host.close && tabId ? <Button tone="studio" variant="secondary" size="sm" onClick={() => host.close?.(tabId)}>Close</Button> : null;
  if (!locator) return <Unavailable close={close} />;
  // Keyed by the locator: a different item (Web reuses its one `__shared__` window) starts over with nothing carried.
  return <SharedItem key={studioSharedLocatorKey(locator)} host={host} tabId={tabId} locator={locator} close={close} />;
}
