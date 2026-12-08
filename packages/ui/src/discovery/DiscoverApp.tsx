import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ExternalLink, Plus } from "lucide-react";
import { DISCOVERY_VIEW_LABELS, programmeWeek, type CreateProgrammeRequest, type DiscoveryLink, type DiscoveryView, type InvitationFilter, InvitationFilterSchema, type Programme } from "@matrix-os/contracts/discovery";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { createDiscoveryClient, DiscoveryClientError, type DiscoveryClient } from "./client/discovery-client.js";
import { EmptyTile } from "./empty/EmptyTiles.js";
import type { EmptyTileKind } from "./empty/empty-tiles-copy.js";
import { CreateProgrammeDialog } from "./home/CreateProgrammeDialog.js";
import { DiscoveryHome } from "./home/DiscoveryHome.js";
import { FirstDiscovery } from "./home/FirstDiscovery.js";
import { DiscoverySidebarGroup } from "./sidebar/DiscoverySidebarGroup.js";
import { InterviewsView } from "./interviews/InterviewsView.js";
import { FilteredInvitations } from "./interviews/FilteredInvitations.js";
import { PrivacySettings } from "./settings/PrivacySettings.js";
import { IntegrationsSettings } from "./settings/IntegrationsSettings.js";
import { QuestionnairesView } from "./questionnaires/QuestionnairesView.js";
import { OpportunitiesView } from "./decide/OpportunitiesView.js";
import { AdoptionView } from "./adoption/AdoptionView.js";
import { PeopleAndRoles } from "./settings/PeopleAndRoles.js";
import type { FirstDiscoveryPath } from "./home/FirstDiscovery.js";
import { useDelayedFlag, useDiscovery } from "./use-discovery.js";
import { DiscoverScopeContext } from "./use-shortcut.js";
import { DiscoveryStudioContext } from "./primitives/studio-context.js";
import { usePublishDiscoverView } from "./active-view.js";

const VIEW_EMPTY: Partial<Record<DiscoveryView, EmptyTileKind>> = {
  interviews: "interviews",
  questionnaires: "responses",
  captures: "captures",
  processes: "processes",
  sops: "sops",
  opportunities: "ideas",
};

export interface DiscoverAppProps {
  /** Gateway origin plus any `/vm/<handle>` prefix; "" for same-origin. */
  baseUrl?: string;
  client?: DiscoveryClient;
  /** Electron Desktop records captures; Web shows "Open Matrix Desktop". */
  captureAvailable?: boolean;
  /** Hide the in-window Discovery nav when the Team rail renders it. */
  hideNav?: boolean;
  /** Use the Appearance-driven styles of a tab hosted inside Studio. */
  studio?: boolean;
  now?: () => number;
  pollMs?: number;
  /** The view to open on (a Studio tab's `params.view`). */
  initialView?: DiscoveryView;
}

type DiscoveryState = ReturnType<typeof useDiscovery>;
type HomeAction = "new-interview" | "share-report";
const HOME_ACTION_FOCUS: Record<HomeAction, string> = {
  "new-interview": ".mdisc-wizard input",
  "share-report": '[role="tab"][aria-selected="true"]',
};

/** The `__discover__` built-in: Discovery home, first run and the Discovery views (spec 2790). */
export function DiscoverApp({ baseUrl = "", client: injected, captureAvailable = false, hideNav = false, studio = false, now = Date.now, pollMs, initialView = "programmes" }: DiscoverAppProps) {
  const client = useMemo(() => injected ?? createDiscoveryClient({ baseUrl }), [injected, baseUrl]);
  const state = useDiscovery(client, pollMs ? { pollMs } : {});
  const showSkeleton = useDelayedFlag(state.load.kind === "loading");
  const surfaceClass = studio ? "mdisc-root mdisc-studio" : "mdisc-root";

  if (state.load.kind === "unavailable") {
    return <Centered className={surfaceClass} title="Discover is off on this computer" body="Turn on Studio v2 and Discover to find the work worth automating." />;
  }
  if (state.load.kind === "error") {
    return <Centered className={surfaceClass} title="Discover could not load" body={state.load.message} action={<button type="button" className="mdisc-button" onClick={() => void state.reload()}>Try again</button>} />;
  }
  if (state.load.kind === "loading" || !state.status) {
    return <div className={surfaceClass} aria-busy="true">{showSkeleton ? <div className="mdisc-skeleton" aria-label="Loading Discover" /> : null}</div>;
  }
  return (
    <DiscoveryStudioContext value={studio}>
      <DiscoverWorkspace key={initialView} state={state} client={client} captureAvailable={captureAvailable} hideNav={hideNav} studio={studio} surfaceClass={surfaceClass} now={now} initialView={initialView} />
    </DiscoveryStudioContext>
  );
}

/**
 * The view on screen plus a one-shot Home shortcut. The destination reads the shortcut on mount,
 * so it is consumed after one commit: a later programme switch opens the ordinary list, even if
 * the previous wizard was closed. The launching header button unmounts, so focus moves into the
 * destination. Studio tabs publish their view for the Team rail.
 */
function useDestination(initialView: DiscoveryView, studio: boolean) {
  const [destination, setDestination] = useState<{ view: DiscoveryView; homeAction?: HomeAction }>({ view: initialView });
  const { view, homeAction = null } = destination;
  const scrollRef = useRef<HTMLDivElement>(null);
  usePublishDiscoverView(view, studio);
  useEffect(() => {
    if (!homeAction) return;
    scrollRef.current?.querySelector<HTMLElement>(HOME_ACTION_FOCUS[homeAction])?.focus();
    setDestination(current => current === destination ? { view } : current);
  }, [destination, homeAction, view]);
  const go = useCallback((next: DiscoveryView) => setDestination({ view: next }), []);
  const openHomeAction = useCallback((action: HomeAction) => {
    setDestination({ view: action === "new-interview" ? "interviews" : "adoption", homeAction: action });
  }, []);
  return { view, homeAction, go, openHomeAction, scrollRef };
}

function DiscoverWorkspace({ state, client, captureAvailable, hideNav, studio, surfaceClass, now, initialView }: { state: DiscoveryState; client: DiscoveryClient; captureAvailable: boolean; hideNav: boolean; studio: boolean; surfaceClass: string; now: () => number; initialView: DiscoveryView }) {
  const { view, homeAction, go, openHomeAction: goHomeAction, scrollRef } = useDestination(initialView, studio);
  /** A home count's filter (#4210); any other navigation clears it. */
  const [filter, setFilter] = useState<InvitationFilter | null>(null);
  const setView = (next: DiscoveryView) => { setFilter(null); go(next); };
  const [creating, setCreating] = useState(false);
  const afterCreate = useRef<DiscoveryView>("programmes");
  const rootRef = useRef<HTMLDivElement>(null);
  const status = state.status!;
  const isAdmin = status.role === "admin";
  const programme = state.programmes.find((p) => p.id === state.selectedId) ?? null;
  const open = (link: DiscoveryLink) => {
    if (link.programmeId && link.programmeId !== state.selectedId) state.setSelectedId(link.programmeId);
    setView(link.view);
    const parsed = InvitationFilterSchema.safeParse(link.filter ?? {});
    setFilter(link.view === "interviews" && parsed.success && (parsed.data.status || parsed.data.team) ? parsed.data : null);
  };
  const openHomeAction = (action: HomeAction) => { setFilter(null); goHomeAction(action); };

  return (
    <DiscoverScopeContext value={rootRef}>
    <div className={surfaceClass} ref={rootRef} tabIndex={-1}>
      {hideNav ? null : (
        <aside className="mdisc-aside">
          <DiscoverySidebarGroup title="Discovery" counts={status.counts} active={view} onSelect={setView} />
          {studio ? null : <ProgrammePicker state={state} />}
        </aside>
      )}
      <main className="mdisc-main">
        {programme ? <ProgrammeHeader programme={programme} now={now} stale={state.stale}
          programmeSelector={studio && state.programmes.length > 1 ? <ProgrammePicker state={state} studio /> : null}
          actions={isAdmin && <ProgrammeActions studio={studio} view={view} onHomeAction={openHomeAction} onCreate={() => setCreating(true)} />}
        /> : null}
        <div className="mdisc-scroll" ref={scrollRef}>
          <ViewContent view={view} homeAction={homeAction} filter={filter} onClearFilter={() => setFilter(null)} state={state} client={client} programme={programme} isAdmin={isAdmin} captureAvailable={captureAvailable} now={now} onOpen={open} onCreate={(path) => { afterCreate.current = path === "interviews" ? "interviews" : "programmes"; setCreating(true); }} />
        </div>
      </main>
      {creating ? <CreateProgramme state={state} hostLabel={status.host.label} onDone={() => { setCreating(false); setView(afterCreate.current); afterCreate.current = "programmes"; }} onCancel={() => setCreating(false)} /> : null}
    </div>
    </DiscoverScopeContext>
  );
}

interface ProgrammeViewProps { client: DiscoveryClient; programme: Programme; isAdmin: boolean; captureAvailable: boolean; now: () => number; changeSeq: number; filter: InvitationFilter | null; onClearFilter: () => void; homeAction: HomeAction | null }

const PROGRAMME_VIEWS: Partial<Record<DiscoveryView, (props: ProgrammeViewProps) => ReactNode>> = {
  interviews: ({ client, programme, isAdmin, now, changeSeq, filter, onClearFilter, homeAction }) => (filter && isAdmin
    ? <FilteredInvitations client={client} programmeId={programme.id} filter={filter} onClear={onClearFilter} />
    : <InterviewsView key={programme.id} client={client} programme={programme} isAdmin={isAdmin} now={now} changeSeq={changeSeq} startNewInterview={homeAction === "new-interview"} />),
  adoption: ({ client, programme, isAdmin, homeAction }) => <AdoptionView key={programme.id} client={client} programme={programme} isAdmin={isAdmin} initialTab={homeAction === "share-report" ? "report" : "projects"} />,
  opportunities: ({ client, programme, isAdmin }) => <OpportunitiesView key={programme.id} client={client} programme={programme} isAdmin={isAdmin} />,
  questionnaires: ({ client, programme, isAdmin, captureAvailable }) => <QuestionnairesView key={programme.id} client={client} programme={programme} isAdmin={isAdmin} desktopCapable={captureAvailable} />,
  settings: ({ client, programme, isAdmin }) => (isAdmin
    ? <div className="mdisc-settings-stack"><PrivacySettings client={client} /><IntegrationsSettings client={client} /><PeopleAndRoles key={programme.id} client={client} programmeId={programme.id} /></div>
    : <EmptyState title="Discovery settings" body="Only programme admins change these." />),
};

function ViewContent({ view, state, client, programme, isAdmin, captureAvailable, now, onOpen, onCreate, filter, onClearFilter, homeAction }: {
  view: DiscoveryView;
  filter: InvitationFilter | null;
  onClearFilter: () => void;
  state: DiscoveryState;
  client: DiscoveryClient;
  programme: Programme | null;
  isAdmin: boolean;
  captureAvailable: boolean;
  now: () => number;
  onOpen: (link: DiscoveryLink) => void;
  onCreate: (path: FirstDiscoveryPath) => void;
  homeAction: HomeAction | null;
}) {
  if (!programme) {
    return isAdmin
      ? <FirstDiscovery captureAvailable={captureAvailable} onChoose={onCreate} />
      : <EmptyState title="No discovery programmes yet" body="An admin starts a programme. You will get an inbox item when you are invited." />;
  }
  if (view === "programmes") {
    if (state.overview?.programme.id === programme.id) {
      return <DiscoveryHome overview={state.overview} now={now()} onOpen={onOpen} onRetryHatch={(role) => void state.retryHatch(role)} />;
    }
    return state.overviewError ? <EmptyState title="Home could not load" body={state.overviewError} /> : null;
  }
  const render = PROGRAMME_VIEWS[view];
  if (render) return render({ client, programme, isAdmin, captureAvailable, now, changeSeq: state.changeSeq, filter, onClearFilter, homeAction });
  const empty = VIEW_EMPTY[view];
  if (empty) return <div className="mdisc-tile-wrap"><EmptyTile kind={empty} /></div>;
  return <EmptyState title={DISCOVERY_VIEW_LABELS[view]} body="Nothing here yet for this programme." />;
}

function ProgrammeActions({ studio, view, onHomeAction, onCreate }: {
  studio: boolean;
  view: DiscoveryView;
  onHomeAction: (action: HomeAction) => void;
  onCreate: () => void;
}) {
  if (!studio) {
    // Web Desktop and Web Canvas: the same Home actions as Studio, plus programme creation.
    return (
      <div className="mdisc-header-actions mdisc-push">
        {view === "programmes" ? <>
          <button type="button" className="mdisc-button" onClick={() => onHomeAction("share-report")}><ExternalLink size={14} aria-hidden="true" /> Share report</button>
          <button type="button" className="mdisc-button mdisc-button-dark" onClick={() => onHomeAction("new-interview")}><Plus size={14} aria-hidden="true" /> New interview</button>
        </> : null}
        <button type="button" className="mdisc-button" onClick={onCreate}><Plus size={14} aria-hidden="true" /> New programme</button>
      </div>
    );
  }
  if (view === "settings") return <Button tone="studio" size="sm" variant="outline" className="mdisc-push" onClick={onCreate}><Plus size={12} aria-hidden="true" /> New programme</Button>;
  if (view !== "programmes") return null;
  return (
    <div className="mdisc-header-actions mdisc-push">
      <Button tone="studio" size="sm" variant="outline" onClick={() => onHomeAction("share-report")}><ExternalLink size={12} aria-hidden="true" /> Share report</Button>
      <Button tone="studio" size="sm" onClick={() => onHomeAction("new-interview")}><Plus size={12} aria-hidden="true" /> New interview</Button>
    </div>
  );
}

function ProgrammeHeader({ programme, now, stale, programmeSelector, actions }: { programme: Programme; now: () => number; stale: boolean; programmeSelector: ReactNode; actions: ReactNode }) {
  const teams = `${programme.teams.length} ${programme.teams.length === 1 ? "team" : "teams"}`;
  return (
    <header className="mdisc-header">
      {programmeSelector ?? <h2>{programme.title}</h2>}
      <span className="mdisc-muted">Week {programmeWeek(programme.startedAt, programme.weeks, new Date(now()))} of {programme.weeks} · {teams} · Runs on {programme.host.label}</span>
      {stale ? <span className="mdisc-muted mdisc-stale" role="status">Offline · showing the last saved view</span> : null}
      {actions}
    </header>
  );
}

function ProgrammePicker({ state, studio = false }: { state: DiscoveryState; studio?: boolean }) {
  if (state.programmes.length < 2) return null;
  if (studio) {
    return (
      <Select value={state.selectedId ?? ""} onValueChange={state.setSelectedId}>
        <SelectTrigger tone="studio" size="sm" className="mdisc-studio-picker" aria-label="Programme"><SelectValue /></SelectTrigger>
        <SelectContent position="popper" className="mdisc-studio-picker-menu">
          {state.programmes.map((p) => <SelectItem key={p.id} value={p.id}>{p.title}{p.status === "archived" ? " (archived)" : ""}</SelectItem>)}
        </SelectContent>
      </Select>
    );
  }
  return (
    <label className="mdisc-field mdisc-programme-pick">
      <span>Programme</span>
      <select value={state.selectedId ?? ""} onChange={(event) => state.setSelectedId(event.target.value)}>
        {state.programmes.map((p) => <option key={p.id} value={p.id}>{p.title}{p.status === "archived" ? " (archived)" : ""}</option>)}
      </select>
    </label>
  );
}

function CreateProgramme({ state, hostLabel, onDone, onCancel }: { state: DiscoveryState; hostLabel: string; onDone: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A create that settles after this dialog closed only updates the programme list; it never
  // closes or navigates away from whatever the person opened since (Codex P1-5).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const create = async (body: CreateProgrammeRequest) => {
    setBusy(true);
    try {
      await state.createProgramme(body);
      if (!mounted.current) return;
      setError(null);
      onDone();
    } catch (cause: unknown) {
      if (mounted.current) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return <CreateProgrammeDialog open hostLabel={hostLabel} busy={busy} error={error} onClose={() => { if (!busy) onCancel(); }} onCreate={(body) => void create(body)} />;
}

function Centered({ className, title, body, action }: { className: string; title: string; body: string; action?: ReactNode }) {
  return <div className={className}><div className="mdisc-center"><EmptyState title={title} body={body} />{action}</div></div>;
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="mdisc-center">
      <div className="mdisc-empty-state">
        <strong>{title}</strong>
        <p className="mdisc-muted">{body}</p>
      </div>
    </div>
  );
}
