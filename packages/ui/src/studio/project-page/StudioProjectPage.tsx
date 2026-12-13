import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Folder, RotateCw } from "lucide-react";
import {
  StudioProjectCheckoutError, StudioProjectSchema, type StudioCheckout, type StudioCheckoutRef, type StudioComputerId, type StudioProject,
  type StudioProjectId, type StudioProjectTargetState,
} from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { PageTabs } from "../primitives/PageTab.js";
import { EmptyState } from "../shell/EmptyState.js";
import type { TabSurfaceProps } from "../registry/registries.js";
import { ProjectCheckoutCard } from "./ProjectCheckoutCard.js";
import { ProjectOverview } from "./ProjectOverview.js";
import {
  StudioProjectPageContext, studioProjectPageId, type StudioProjectCheckoutOccurrence, type StudioProjectPageCatalog, type StudioProjectPageHost,
} from "./project-page-host.js";
import "./project-page.css";

type ProjectState = { status: "loading" | "not_found" | "unavailable" } | { status: "ready"; project: StudioProject };
const PROJECT_TABS = [{ id: "overview", label: "Overview" }, { id: "checkouts", label: "Checkouts" }];

const signalAborted = (signal?: AbortSignal) => signal?.aborted === true;

function useRetired(signal?: AbortSignal) {
  const subscribe = useCallback((changed: () => void) => {
    signal?.addEventListener("abort", changed, { once: true });
    return () => signal?.removeEventListener("abort", changed);
  }, [signal]);
  // Capture the signal identity. Two successive live signals have the same initial aborted value.
  return useSyncExternalStore(subscribe, () => signalAborted(signal), () => false);
}

function findAcceptedCheckout(project: StudioProject, selected: StudioCheckoutRef) {
  if (selected.projectId !== project.projectId) return null;
  const qualified = (checkout: StudioCheckoutRef) => checkout.projectId === selected.projectId
    && checkout.computerId === selected.computerId && checkout.checkoutId === selected.checkoutId;
  const target = project.targets.find(({ computerId }) => computerId === selected.computerId)?.state;
  if (target?.status !== "ready" || !target.checkouts.some(qualified)) return null;
  return project.checkouts.find(qualified) ?? null;
}

function checkoutTargets(project: StudioProject) {
  const cards = new Map<StudioComputerId, { target: StudioProjectTargetState; checkouts: StudioCheckout[] }>(
    project.targets.map(({ computerId, state }) => [computerId, { target: state, checkouts: [] }]),
  );
  for (const checkout of project.checkouts) {
    const card = cards.get(checkout.computerId);
    if (card) card.checkouts.push(checkout);
    else cards.set(checkout.computerId, { target: { status: "unavailable" }, checkouts: [checkout] });
  }
  return [...cards.entries()];
}

function acceptCheckout(project: StudioProject, checkout: StudioCheckout): StudioProject {
  if (checkout.projectId !== project.projectId) return project;
  const withCheckout = <T extends { checkoutId: string }>(entries: T[], next: T) =>
    entries.some(({ checkoutId }) => checkoutId === next.checkoutId)
      ? entries.map((entry) => entry.checkoutId === next.checkoutId ? next : entry)
      : [...entries, next];
  const { projectId, checkoutId, computerId } = checkout;
  return {
    ...project,
    checkouts: withCheckout(project.checkouts, checkout),
    targets: project.targets.map((entry) => {
      if (entry.computerId !== computerId || entry.state.status !== "ready") return entry;
      return { ...entry, state: { status: "ready", checkouts: withCheckout(entry.state.checkouts, { projectId, checkoutId, computerId }) } };
    }),
  };
}

function CheckoutCards({ project, host, catalog, active, onConfirmed, onOpen, onReload }: {
  project: StudioProject;
  host: StudioProjectPageHost;
  catalog: StudioProjectPageCatalog;
  active: boolean;
  onConfirmed(checkout: StudioCheckout): void;
  onOpen?(checkout: StudioCheckout): void;
  onReload(): void;
}) {
  const cards = useMemo(() => checkoutTargets(project).map(([computerId, data]) => ({
    ...data, computerId, computer: host.computerFor(computerId), binding: host.cloneBindingFor(computerId),
  })), [host, project]);
  const headingId = useId();
  const computerCount = new Set(project.checkouts.map(({ computerId }) => computerId)).size;
  return (
    <section className="st-project-checkouts" aria-labelledby={headingId}>
      <h2 className="st-project-page-section" id={headingId}>Checkouts</h2>
      <div className="st-project-checkouts-content">
        <p className="st-project-checkouts-summary">
          {computerCount === 0 ? "No confirmed checkouts" : `Checked out on ${computerCount} ${computerCount === 1 ? "computer" : "computers"}`}
        </p>
        {cards.map(({ computerId, computer, target, checkouts, binding }) => (
          <ProjectCheckoutCard key={computerId} projectId={project.projectId}
            computerId={computerId} name={computer?.name ?? computerId} identity={computer?.identity}
            isHome={project.homeComputerId === computerId} active={active} target={target} checkouts={checkouts} binding={binding}
            catalogSignal={catalog.signal} onConfirmed={onConfirmed} onOpen={onOpen}
            onFixComputer={host.fixComputer ? () => host.fixComputer?.(computerId) : undefined} onReload={onReload} />
        ))}
      </div>
    </section>
  );
}

function ProjectPage({ projectId, host, catalog, active, occurrence }: {
  projectId: StudioProjectId;
  host: StudioProjectPageHost;
  catalog: StudioProjectPageCatalog;
  active: boolean;
  occurrence: StudioProjectCheckoutOccurrence | null;
}) {
  const [state, setState] = useState<ProjectState>({ status: "loading" });
  const [refresh, setRefresh] = useState(0);
  const [openFailed, setOpenFailed] = useState(false);
  const [checkoutsFor, setCheckoutsFor] = useState<AbortSignal | null>(null);
  const occurrenceRetired = useRetired(occurrence?.signal);
  const catalogRetired = useRetired(catalog.signal);
  const confirmedRevision = useRef(0);
  const folderOpener = useRef<AbortController | null>(null);
  const onReload = () => setRefresh((value) => value + 1);
  useLayoutEffect(() => {
    if (!active || !host.openCheckout) return;
    const observer = new AbortController();
    folderOpener.current = observer;
    return () => {
      observer.abort();
      folderOpener.current = null;
    };
  }, [active, host.openCheckout, catalog]);

  const onOpen = async (checkout: StudioCheckout) => {
    if (!folderOpener.current || !host.openCheckout || checkout.projectId !== projectId) return;
    const signal = AbortSignal.any([folderOpener.current.signal, catalog.signal]);
    if (signal.aborted) return;
    setOpenFailed(false);
    try { await host.openCheckout(checkout, signal); }
    catch (error: unknown) {
      if (signal.aborted) return;
      console.warn("[studio] Project checkout open failed:", error instanceof Error ? error.name : "UnknownError");
      setOpenFailed(true);
    }
  };
  useEffect(() => {
    const observer = new AbortController();
    const signal = AbortSignal.any([catalog.signal, observer.signal]);
    const revision = confirmedRevision.current;
    const current = () => !signal.aborted && confirmedRevision.current === revision;
    if (!signal.aborted) {
      void catalog.readProject(projectId, signal).then((value) => {
        if (!current()) return;
        const parsed = StudioProjectSchema.safeParse(value);
        setState(parsed.success && parsed.data.projectId === projectId ? { status: "ready", project: parsed.data } : { status: "unavailable" });
      }).catch((error: unknown) => {
        if (!current()) return;
        const notFound = error instanceof StudioProjectCheckoutError && error.code === "not_found";
        if (!notFound) console.warn("[studio] Project unavailable:", error instanceof Error ? error.name : "UnknownError");
        setState({ status: notFound ? "not_found" : "unavailable" });
      });
    }
    return () => observer.abort();
  }, [projectId, catalog, refresh]);

  const onConfirmed = useCallback((checkout: StudioCheckout) => {
    if (catalog.signal.aborted || checkout.projectId !== projectId) return;
    confirmedRevision.current += 1;
    setState((current) => current.status === "ready" ? { status: "ready", project: acceptCheckout(current.project, checkout) } : current);
    if (!host.onCheckoutConfirmed) return;
    try { host.onCheckoutConfirmed(checkout); }
    catch (error: unknown) {
      console.warn("[studio] Project checkout inventory refresh failed:", error instanceof Error ? error.name : "UnknownError");
    }
  }, [catalog, host, projectId]);

  if (catalogRetired) return <EmptyState icon={Folder} title="Project unavailable" />;
  if (state.status === "loading") return <p className="st-project-load" role="status">Loading Project…</p>;
  if (state.status !== "ready") return <EmptyState icon={Folder} title={state.status === "not_found" ? "Project not found" : "Project unavailable"}
    actions={<Button tone="studio" variant="outline" onClick={onReload}><RotateCw aria-hidden />Retry</Button>} />;

  const { project } = state;
  const home = project.homeComputerId && (host.computerFor(project.homeComputerId)?.name ?? project.homeComputerId);
  const checkout = occurrence && !occurrenceRetired ? findAcceptedCheckout(project, occurrence.checkout) : null;
  const overview = checkout && occurrence ? { checkout, occurrence } : null;
  const showOverview = overview !== null && checkoutsFor !== overview.occurrence.signal;
  return (
    <div className="st-project-page ph-no-capture" data-has-overview={overview ? "true" : undefined}>
      <header className="st-project-page-header">
        {!overview ? <span className="st-project-page-icon" aria-hidden>{project.name.slice(0, 1)}</span> : null}
        <h1>{project.name}</h1>
        {overview ? <div className="st-project-overview-meta">
          {overview.checkout.git.branch ? <span>{overview.checkout.git.branch}</span> : null}
          {home ? <span>Home on {home}{project.homeState === "unavailable" ? " · unavailable" : ""}</span> : null}
        </div> : home ? <span className="st-project-page-home">Home: {home}{project.homeState === "unavailable" ? " · unavailable" : ""}</span> : null}
      </header>
      {overview ? <div className="st-project-overview-tabs">
        <PageTabs items={PROJECT_TABS} value={showOverview ? "overview" : "checkouts"} label="Project"
          onChange={(tab) => setCheckoutsFor(tab === "checkouts" ? overview.occurrence.signal : null)} />
      </div> : null}
      {overview && showOverview ? <ProjectOverview checkout={overview.checkout} occurrence={overview.occurrence}
        computerName={host.computerFor(overview.checkout.computerId)?.name ?? overview.checkout.computerId}
        catalogKey={catalog.key} catalogSignal={catalog.signal} active={active} /> : null}
      {openFailed ? <p className="st-project-load" role="alert">This checkout is unavailable.</p> : null}
      <div hidden={showOverview} role={overview ? "tabpanel" : undefined} aria-label={overview ? "Checkouts" : undefined}>
        <CheckoutCards project={project} host={host} catalog={catalog} active={active} onConfirmed={onConfirmed} onReload={onReload}
          onOpen={host.openCheckout ? onOpen : undefined} />
      </div>
    </div>
  );
}

export function StudioProjectPageSurface({ tabId, tabRef, active }: TabSurfaceProps) {
  const host = useContext(StudioProjectPageContext);
  const projectId = studioProjectPageId(tabRef);
  const computerId = tabRef?.kind === "builtin" ? tabRef.computerId : null;
  const catalog = host?.catalog;
  if (!projectId || !host || !catalog || (catalog.computerId ?? "local") !== computerId) {
    return <EmptyState icon={Folder} title="Project unavailable" />;
  }
  return <ProjectPage key={JSON.stringify([catalog.key, computerId, projectId])} projectId={projectId} host={host} catalog={catalog}
    active={active} occurrence={host.checkoutForTab?.(tabId) ?? null} />;
}
