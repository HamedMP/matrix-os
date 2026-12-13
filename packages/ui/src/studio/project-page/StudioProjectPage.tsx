import { useLibrary } from "../shell/LibraryContext.js";
import { PlaceTitle } from "../shell/PlaceTitle.js";
import { EditPlaceIcon } from "../shell/LibraryAppearance.js";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Folder, GitBranch, MessageSquare, RotateCw, Terminal } from "lucide-react";
import {
  StudioProjectCheckoutError, StudioProjectSchema, type StudioCheckout, type StudioComputerId, type StudioProject,
  type StudioProjectId, type StudioProjectTargetState,
} from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { EmptyState } from "../shell/EmptyState.js";
import type { TabSurfaceProps } from "../registry/registries.js";
import { ProjectCheckoutCard } from "./ProjectCheckoutCard.js";
import {
  StudioProjectPageContext, studioProjectPageId, type StudioProjectPageCatalog, type StudioProjectPageHost,
} from "./project-page-host.js";
import "./project-page.css";

type ProjectState = { status: "loading" | "not_found" | "unavailable" } | { status: "ready"; project: StudioProject };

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
          {computerCount === 0 ? `${project.name} has no confirmed checkouts`
            : `${project.name} is checked out on ${computerCount} ${computerCount === 1 ? "computer" : "computers"}`}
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

function ProjectPage({ projectId, host, catalog, active }: {
  projectId: StudioProjectId;
  host: StudioProjectPageHost;
  catalog: StudioProjectPageCatalog;
  active: boolean;
}) {
  const library=useLibrary();
  const [state, setState] = useState<ProjectState>({ status: "loading" });
  const [refresh, setRefresh] = useState(0);
  const [openFailed, setOpenFailed] = useState(false);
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
    try { host.onCheckoutConfirmed?.(checkout); }
    catch (error: unknown) {
      console.warn("[studio] Project checkout inventory refresh failed:", error instanceof Error ? error.name : "UnknownError");
    }
  }, [catalog, host, projectId]);

  if (catalog.signal.aborted) return <EmptyState icon={Folder} title="Project unavailable" />;
  if (state.status === "loading") return <p className="st-project-load" role="status">Loading Project…</p>;
  if (state.status !== "ready") return <EmptyState icon={Folder} title={state.status === "not_found" ? "Project not found" : "Project unavailable"}
    actions={<Button tone="studio" variant="outline" onClick={onReload}><RotateCw aria-hidden />Retry</Button>} />;

  const { project } = state;
  const row=library?.scopes.Projects.find(r=>r.scope.kind==="project" && r.scope.id===project.projectId && (!project.homeComputerId || project.homeComputerId===r.scope.computerId));
  const home = project.homeComputerId && (host.computerFor(project.homeComputerId)?.name ?? project.homeComputerId);
  // Figma 5.4: the header names the home checkout's branch and starts work there.
  const homeCheckout = project.checkouts.find(({ computerId }) => computerId === project.homeComputerId) ?? project.checkouts[0];
  const branch = homeCheckout?.git.branch;
  return (
    <div className="st-project-page ph-no-capture">
      <header className="st-project-page-header">
        {row ? <><EditPlaceIcon row={row}/><PlaceTitle title={row.label} kind="Project" rename={library?.projectRename?.(row)}/></> : <><span className="st-project-page-icon" aria-hidden>{project.name.slice(0, 1)}</span>
        <h1>{project.name}</h1></>}
        {branch ? <span className="st-project-page-repo" aria-label={`Branch ${branch}`}><GitBranch aria-hidden />{branch}</span> : null}
        {home ? <span className="st-project-page-home">Home: {home}{project.homeState === "unavailable" ? " · unavailable" : ""}</span> : null}
        <span className="st-project-page-spacer" />
        {host.newChat ? <Button tone="studio" variant="outline" size="sm" onClick={() => host.newChat?.(project.projectId)}>
          <MessageSquare aria-hidden />New chat</Button> : null}
        {host.openTerminal && homeCheckout && (host.canOpenTerminal?.(homeCheckout) ?? true) ? <Button tone="studio" variant="primary" size="sm" onClick={() => host.openTerminal?.(homeCheckout)}>
          <Terminal aria-hidden />New terminal</Button> : null}
      </header>
      {openFailed ? <p className="st-project-load" role="alert">This checkout is unavailable.</p> : null}
      <CheckoutCards project={project} host={host} catalog={catalog} active={active} onConfirmed={onConfirmed} onReload={onReload}
        onOpen={host.openCheckout ? onOpen : undefined} />
    </div>
  );
}

export function StudioProjectPageSurface({ tabRef, active }: TabSurfaceProps) {
  const host = useContext(StudioProjectPageContext);
  const projectId = studioProjectPageId(tabRef);
  const computerId = tabRef?.kind === "builtin" ? tabRef.computerId : null;
  const catalog = host?.catalog;
  if (!projectId || !host || !catalog || (catalog.computerId ?? "local") !== computerId) {
    return <EmptyState icon={Folder} title="Project unavailable" />;
  }
  return <ProjectPage key={JSON.stringify([catalog.key, computerId, projectId])} projectId={projectId} host={host} catalog={catalog} active={active} />;
}
