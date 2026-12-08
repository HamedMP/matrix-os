import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { SlackRoute, SlackRouteSettings, SlackWorkspaceSummary } from "@matrix-os/contracts";
import { MessagingRequestError, type MessagingClient } from "../messaging-client.js";
import { Switch } from "./MessagingSwitch.js";
import { SlackChannelsTable } from "./SlackChannelsTable.js";
import { SlackSpendTable } from "./SlackSpendTable.js";
import { Button } from "../../Button.js";
import { MessagingSelect } from "../MessagingSelect.js";
import type { CollaborationDirectApi } from "../../collaboration/direct-api.js";
import { loadDiscoveryItems } from "../../organization-drive/paging.js";

/**
 * Spec 2795 B1, Figma 42.2 (3141:87813): Slack status pill, Workspace group (3141:87783)
 * and Routes group (3141:87812). Optimistic toggles reconcile with the server revision;
 * a 409 keeps the user's value next to "Keep mine / Use theirs" (R-X2).
 */
export const SLACK_ROUTE_COPY: Record<SlackRoute, { title: string; detail: string; unavailable?: string }> = {
  dm: { title: "DMs run on the person's own computer", detail: "Route 1" },
  bound: { title: "Bound channels run on the project's computer", detail: "Route 2 · membership rechecked on every message" },
  unbound: { title: "Unbound channels use the org agent computer", detail: "Route 3 · public reply, per-channel grants",
    unavailable: "Route 3 · available once your organization has an agent computer" },
  rabbit: { title: "@Matrix +<rabbit> routes to that rabbit", detail: "Route 4",
    unavailable: "Route 4 · available once rabbits can answer in Slack" },
};
/** Routes 3 and 4 have no runtime yet (B4/B5); their switches stay off and disabled. */
const AVAILABLE_ROUTES: readonly SlackRoute[] = ["dm", "bound"];
const TAB_LABELS = { workspace: "Workspace", channels: "Channels", spend: "Spend" };
type SlackTab = keyof typeof TAB_LABELS;

type Load =
  | { state: "loading" }
  | { state: "unavailable" }
  | { state: "error" }
  | { state: "empty"; organizations: Awaited<ReturnType<MessagingClient["slack"]["adminOrganizations"]>> }
  | { state: "ready"; workspace: SlackWorkspaceSummary; workspaces: SlackWorkspaceSummary[]; settings: SlackRouteSettings };

const group: CSSProperties = { border: "1px solid var(--matrix-border, var(--border))", borderRadius: 12, overflow: "hidden", marginBottom: 24 };
const rowStyle: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "12px 14px" };
const muted: CSSProperties = { fontSize: 12, color: "var(--matrix-muted-fg, var(--muted-foreground))", margin: "2px 0 0" };

function Row({ title, detail, children, divider }: { title: string; detail: string; children?: ReactNode; divider: boolean }) {
  return (
    <div style={{ ...rowStyle, borderTop: divider ? "1px solid var(--matrix-border, var(--border))" : undefined }}>
      <div style={{ minWidth: 0 }}>
        <p style={{ fontSize: 13, fontWeight: 500, margin: 0 }}>{title}</p>
        <p style={muted}>{detail}</p>
      </div>
      {children}
    </div>
  );
}

function installedLine(workspace: SlackWorkspaceSummary): string {
  const name = workspace.teamName ?? workspace.teamId;
  if (!workspace.installedAt) return name;
  return `${name} · installed ${new Date(workspace.installedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

export function linkedPeopleLine(count: number): string {
  // Never a success claim over an empty set.
  if (count === 0) return "No members yet";
  return count === 1 ? "1 person linked to a Matrix account" : `${count} people linked to Matrix accounts`;
}

async function loadSlackProjectChoices(collaboration: CollaborationDirectApi, organizationId: string) {
  const items = await loadDiscoveryItems((path) => collaboration.get(path), "shared", 3);
  return items.flatMap((item) => {
    if (item.status !== "accepted" || item.organizationId !== organizationId || !item.resource
      || !("project" in item.resource) || item.resource.scope.role !== "owner" || item.resource.project.status !== "active"
      || !item.resource.overview) return [];
    return [{ value: item.scopeId, label: item.resource.overview.name }];
  });
}

export function SlackWorkspacePanel({ client, onOpen, collaboration }: {
  client: MessagingClient; onOpen?: (url: string) => void; collaboration?: CollaborationDirectApi | null;
}) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [conflict, setConflict] = useState<SlackRouteSettings | null>(null);
  const [saveError, setSaveError] = useState(false);
  const pending = useRef<SlackRouteSettings | null>(null);
  const [tab, setTab] = useState<SlackTab>("workspace");

  // The selected workspace survives refreshes; a removed one falls back to the first.
  const selected = useRef<string | null>(null);
  const refresh = useCallback(async () => {
    setLoad({ state: "loading" });
    try {
      const workspaces = await client.slack.workspaces();
      const workspace = workspaces.find((candidate) => candidate.teamId === selected.current) ?? workspaces[0];
      if (!workspace) { setLoad({ state: "empty", organizations: await client.slack.adminOrganizations() }); return; }
      selected.current = workspace.teamId;
      setLoad({ state: "ready", workspace, workspaces, settings: await client.slack.routes.get(workspace.teamId) });
    } catch (error: unknown) {
      // Off or not deployed: the Slack panel stays out of the way instead of erroring.
      setLoad(error instanceof MessagingRequestError && error.status === 503 ? { state: "unavailable" } : { state: "error" });
    }
  }, [client]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (load.state !== "loading") { setShowSkeleton(false); return; }
    // Skeletons appear only after 150 ms, never as a flash.
    const timer = setTimeout(() => setShowSkeleton(true), 150);
    return () => clearTimeout(timer);
  }, [load.state]);

  const save = useCallback(async (next: SlackRouteSettings, baseRevision: number) => {
    if (load.state !== "ready") return;
    pending.current = next;
    setSaveError(false);
    try {
      const result = await client.slack.routes.update(load.workspace.teamId, {
        routes: next.routes, connectDm: next.connectDm, generation: next.generation, baseRevision,
      });
      if (pending.current !== next) return;
      if (result.status === "conflict") { setConflict(result.current); return; }
      setConflict(null);
      setLoad((current) => current.state === "ready" ? { ...current, settings: result.settings } : current);
    } catch (error: unknown) {
      if (pending.current !== next) return;
      console.warn("[messaging] Slack route save failed", error instanceof Error ? error.name : "UnknownError");
      // Keep the user's value visible; never silently revert.
      setSaveError(true);
    }
  }, [client, load]);

  const change = (patch: Partial<Pick<SlackRouteSettings, "connectDm">> & { route?: [SlackRoute, boolean] }) => {
    if (load.state !== "ready" || !load.settings.canEdit) return;
    const base = load.settings;
    const next: SlackRouteSettings = { ...base, ...(patch.connectDm === undefined ? {} : { connectDm: patch.connectDm }),
      routes: patch.route ? { ...base.routes, [patch.route[0]]: patch.route[1] } : base.routes };
    setLoad({ ...load, settings: next });
    void save(next, conflict?.revision ?? base.revision);
  };

  if (load.state === "empty") return <section aria-label="Slack" style={{ ...group, padding: 16 }}>
    <p style={muted}>Slack isn't installed for your organization yet. An org admin can install it to let people @mention Matrix.</p>
    {load.organizations.length ? <SlackInstallControl client={client} organizations={load.organizations} onOpen={onOpen} onRefresh={() => void refresh()} /> : null}
  </section>;
  if (load.state !== "ready") return <PanelStatus state={load.state} showSkeleton={showSkeleton} onRetry={() => void refresh()} />;
  const { workspace, workspaces, settings } = load;
  const choose = (teamId: string) => { if (teamId === workspace.teamId) return; selected.current = teamId; pending.current = null; setConflict(null); setSaveError(false); void refresh(); };
  const readOnly = !settings.canEdit;
  const reinstalled = conflict !== null && conflict.generation !== settings.generation;
  const loadProjects = collaboration ? () => loadSlackProjectChoices(collaboration, workspace.organizationId) : undefined;
  return (
    <section aria-label="Slack">
      <SlackWorkspaceNavigation workspace={workspace} workspaces={workspaces} tab={tab} onTab={setTab} choose={choose} />
      {tab === "spend" ? <SlackSpendTable client={client} teamId={workspace.teamId} /> : tab === "channels" ? (
        <SlackChannelsTable key={workspace.teamId} client={client} teamId={workspace.teamId} installationGeneration={settings.generation} loadProjects={loadProjects} />
      ) : <>
      {readOnly ? <p style={{ ...muted, marginBottom: 12 }}>Only org admins can change these settings.</p> : null}
      {conflict ? (
        <SlackRouteConflict reinstalled={reinstalled} onKeepMine={() => void save(settings, conflict.revision)}
          onUseTheirs={() => { pending.current = null; setLoad({ ...load, settings: conflict }); setConflict(null); }} />
      ) : null}
      {saveError ? (
        <div role="alert" style={{ ...group, padding: 12, display: "flex", gap: 12, alignItems: "center" }}>
          <span style={{ fontSize: 13 }}>Couldn't save. Your change is still shown.</span>
          <Button size="sm" variant="secondary" type="button" onClick={() => void save(settings, settings.revision)}>Try again</Button>
        </div>
      ) : null}
      {!readOnly && !reinstalled ? <SlackInstallControl key={workspace.teamId} client={client} organizationId={workspace.organizationId}
        onOpen={onOpen} onRefresh={() => { pending.current = null; setConflict(null); setSaveError(false); void refresh(); }} /> : null}
      <WorkspaceGroups workspace={workspace} settings={settings} readOnly={readOnly || reinstalled} change={change} />
      </>}
    </section>
  );
}

function SlackWorkspaceNavigation({ workspace, workspaces, tab, choose, onTab }: {
  workspace: SlackWorkspaceSummary; workspaces: SlackWorkspaceSummary[]; tab: SlackTab; choose: (teamId: string) => void; onTab: (tab: SlackTab) => void;
}) {
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
        <h3 style={{ fontSize: 18, fontWeight: 600, margin: 0 }}>Slack</h3>
        <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 6, background: "var(--matrix-success-bg, #e7f6ec)", color: "var(--matrix-success-fg, #11713c)" }}>
          {`Installed · ${workspace.teamName ?? workspace.teamId}`}
        </span>
      </div>
      {workspaces.length > 1 ? (
        <div role="group" aria-label="Slack workspaces" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
          {workspaces.map((candidate) => (
            <Button size="sm" variant={candidate.teamId === workspace.teamId ? "primary" : "secondary"} key={candidate.teamId} type="button"
              aria-pressed={candidate.teamId === workspace.teamId} onClick={() => choose(candidate.teamId)}>
              {candidate.teamName ?? candidate.teamId}
            </Button>
          ))}
        </div>
      ) : null}
      <div role="tablist" aria-label="Slack settings" style={{ display: "flex", gap: 12, marginBottom: 16 }}>
        {(["workspace", "channels", "spend"] as const).map((id) => (
          <Button size="sm" variant="secondary" key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => onTab(id)}
            style={{ fontSize: 13, fontWeight: tab === id ? 600 : 400, borderBottom: tab === id ? "2px solid currentColor" : "2px solid transparent", background: "none" }}>
            {TAB_LABELS[id]}
          </Button>
        ))}
      </div>
    </>
  );
}

function SlackRouteConflict({ reinstalled, onKeepMine, onUseTheirs }: {
  reinstalled: boolean; onKeepMine: () => void; onUseTheirs: () => void;
}) {
  return (
    <div role="alert" style={{ ...group, padding: 12, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
      <span style={{ fontSize: 13 }}>{reinstalled ? "Slack was reinstalled. Load the new settings before making changes." : "Changed elsewhere."}</span>
      {!reinstalled ? <Button size="sm" variant="secondary" type="button" onClick={onKeepMine}>Keep mine</Button> : null}
      <Button size="sm" variant="secondary" type="button" onClick={onUseTheirs}>Use theirs</Button>
    </div>
  );
}

function SlackInstallControl({ client, organizationId, organizations = [], onOpen, onRefresh }: {
  client: MessagingClient;
  organizationId?: string;
  organizations?: Awaited<ReturnType<MessagingClient["slack"]["adminOrganizations"]>>;
  onOpen?: (url: string) => void;
  onRefresh: () => void;
}) {
  const [selected, setSelected] = useState(organizationId ?? organizations[0]?.organizationId ?? "");
  const [request, setRequest] = useState<{ status: "idle" | "loading" | "error" } | { status: "ready"; url: string }>({ status: "idle" });
  const start = async () => {
    setRequest({ status: "loading" });
    try { setRequest({ status: "ready", url: await client.slack.startInstallation(selected) }); }
    catch (error: unknown) {
      console.warn("[messaging] Slack installation unavailable", error instanceof Error ? error.name : "UnknownError");
      setRequest({ status: "error" });
    }
  };
  return (
    <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, margin: "8px 0" }}>
      {organizations.length > 1 ? <MessagingSelect label="Organization" value={selected}
        disabled={request.status === "loading"} options={organizations.map(({ organizationId, name }) => ({ value: organizationId, label: name }))}
        onChange={(value) => { setSelected(value); setRequest({ status: "idle" }); }} /> : null}
      {request.status === "ready" ? (
        <>
          <a href={request.url} target="_blank" rel="noopener noreferrer" onClick={onOpen ? (event) => {
            event.preventDefault();
            onOpen(request.url);
          } : undefined}>Continue to Slack</a>
          <Button size="sm" variant="secondary" type="button" onClick={onRefresh}>Refresh Slack status</Button>
        </>
      ) : <Button size="sm" variant="secondary" type="button" disabled={!selected || request.status === "loading"}
        onClick={() => void start()}>{organizationId ? "Reinstall Slack" : "Install Slack"}</Button>}
      {request.status === "error" ? <span role="alert" style={muted}>Couldn't start Slack installation.</span> : null}
    </div>
  );
}

type Change = (patch: Partial<Pick<SlackRouteSettings, "connectDm">> & { route?: [SlackRoute, boolean] }) => void;

/** Workspace group (3141:87783) and Routes group (3141:87812). */
function WorkspaceGroups({ workspace, settings, readOnly, change }: { workspace: SlackWorkspaceSummary; settings: SlackRouteSettings; readOnly: boolean; change: Change }) {
  return (
    <>
        <h4 style={{ fontSize: 14, fontWeight: 600, margin: "0 0 8px" }}>Workspace</h4>
        <div style={group}>
          <Row title="Workspace" detail={installedLine(workspace)} divider={false} />
          <Row title="Linked people" detail={linkedPeopleLine(workspace.linkedPeople)} divider />
          <Row title="Connect DM for unlinked people" detail="One DM with a link; the original message is replayed after linking." divider>
            <Switch label="Connect DM for unlinked people" checked={settings.connectDm} disabled={readOnly}
              onCheckedChange={(checked) => change({ connectDm: checked })} />
          </Row>
          <Row title="Slack Connect guests" detail="External guests cannot use Matrix." divider>
            <span style={{ fontSize: 13 }}>Denied</span>
          </Row>
        </div>
        <h4 style={{ fontSize: 14, fontWeight: 600, margin: "0 0 8px" }}>Routes</h4>
        <div style={group}>
          {(Object.keys(SLACK_ROUTE_COPY) as SlackRoute[]).map((route, index) => {
            const available = AVAILABLE_ROUTES.includes(route);
            const copy = SLACK_ROUTE_COPY[route];
            return (
              <Row key={route} title={copy.title} detail={available ? copy.detail : copy.unavailable ?? copy.detail} divider={index > 0}>
                <Switch label={copy.title} checked={available && settings.routes[route]} disabled={readOnly || !available}
                  onCheckedChange={(checked) => change({ route: [route, checked] })} />
              </Row>
            );
          })}
        </div>
    </>
  );
}

/** Unavailable, loading and retry states. */
function PanelStatus({ state, showSkeleton, onRetry }: { state: "loading" | "unavailable" | "error"; showSkeleton: boolean; onRetry: () => void }) {
  if (state === "unavailable") return null;
  if (state === "loading") return showSkeleton ? <section aria-label="Slack" aria-busy="true" style={{ ...group, height: 120 }} /> : null;
  return (
    <section aria-label="Slack" style={{ ...group, padding: 16 }}>
      <p style={{ margin: 0, fontSize: 13 }} role="alert">Slack settings are unavailable right now.</p>
      <Button size="sm" variant="secondary" type="button" onClick={onRetry} style={{ marginTop: 8 }}>Try again</Button>
    </section>
  );
}
