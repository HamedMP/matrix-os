import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { SlackRoute, SlackRouteSettings, SlackWorkspaceSummary } from "@matrix-os/contracts";
import { MessagingRequestError, type MessagingClient } from "../messaging-client.js";
import { SlackChannelsTable } from "./SlackChannelsTable.js";
import { SlackSpendTable } from "./SlackSpendTable.js";
import { Button } from "../../Button.js";
import { PageTabs } from "../../studio/primitives/PageTab.js";
import { Pill } from "../../studio/primitives/Pill.js";
import { Switch } from "../../studio/primitives/Switch.js";
import "./slack-settings.css";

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
const SLACK_SETTINGS_TABS = [
  { id: "workspace", label: "Workspace" },
  { id: "channels", label: "Channels" },
  { id: "spend", label: "Spend" },
] as const;

type Load =
  | { state: "loading" }
  | { state: "unavailable" }
  | { state: "error" }
  | { state: "empty" }
  | { state: "ready"; workspace: SlackWorkspaceSummary; workspaces: SlackWorkspaceSummary[]; settings: SlackRouteSettings };

const group: CSSProperties = { border: "1px solid var(--studio-border-default, var(--border))", borderRadius: 14, overflow: "hidden", marginBottom: 24 };
const rowStyle: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "12px 16px" };
const muted: CSSProperties = { fontSize: 12, lineHeight: "16px", color: "var(--studio-text-muted, var(--muted-foreground))", margin: "2px 0 0" };

function Row({ title, detail, children, divider }: { title: string; detail: string; children?: ReactNode; divider: boolean }) {
  return (
    <div style={{ ...rowStyle, borderTop: divider ? "1px solid var(--studio-border-default, var(--border))" : undefined }}>
      <div style={{ minWidth: 0 }}>
        <p style={{ fontSize: 13, fontWeight: 500, lineHeight: "18px", margin: 0 }}>{title}</p>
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

export function SlackWorkspacePanel({ client }: { client: MessagingClient }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [conflict, setConflict] = useState<SlackRouteSettings | null>(null);
  const [saveError, setSaveError] = useState(false);
  const pending = useRef<SlackRouteSettings | null>(null);
  const [tab, setTab] = useState("workspace");
  const [tabFocusedByPointer, setTabFocusedByPointer] = useState(false);

  // The selected workspace survives refreshes; a removed one falls back to the first.
  const selected = useRef<string | null>(null);
  const refresh = useCallback(async () => {
    setLoad({ state: "loading" });
    try {
      const workspaces = await client.slack.workspaces();
      const workspace = workspaces.find((candidate) => candidate.teamId === selected.current) ?? workspaces[0];
      if (!workspace) { setLoad({ state: "empty" }); return; }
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
      const result = await client.slack.routes.update(load.workspace.teamId, { routes: next.routes, connectDm: next.connectDm, baseRevision });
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

  if (load.state !== "ready") return <PanelStatus state={load.state} showSkeleton={showSkeleton} onRetry={() => void refresh()} />;
  const { workspace, workspaces, settings } = load;
  const choose = (teamId: string) => { if (teamId === workspace.teamId) return; selected.current = teamId; pending.current = null; setConflict(null); setSaveError(false); void refresh(); };
  const readOnly = !settings.canEdit;
  return (
    <section aria-label="Slack" className="ms-slack-settings" data-view={tab}>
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
      <div className="ms-slack-settings-tabs" data-pointer-focus={tabFocusedByPointer || undefined}
        onPointerDownCapture={() => setTabFocusedByPointer(true)}
        onKeyDownCapture={() => setTabFocusedByPointer(false)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setTabFocusedByPointer(false);
        }}>
        <PageTabs items={SLACK_SETTINGS_TABS} value={tab} onChange={setTab} label="Slack settings" />
      </div>
      {tab === "spend" ? <SlackSpendTable client={client} teamId={workspace.teamId} /> : tab === "channels" ? <SlackChannelsTable client={client} teamId={workspace.teamId} /> : <>
      <div className="ms-slack-settings-header">
        <h3><span className="ms-slack-settings-mark" aria-hidden="true" />Slack</h3>
        <Pill tone="done">{`Installed · ${workspace.teamName ?? workspace.teamId}`}</Pill>
      </div>
      {readOnly ? <p style={{ ...muted, marginBottom: 12 }}>Only org admins can change these settings.</p> : null}
      {conflict ? (
        <div role="alert" style={{ ...group, padding: 12, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontSize: 13 }}>Changed elsewhere.</span>
          <Button size="sm" variant="secondary" type="button" onClick={() => void save(settings, conflict.revision)}>Keep mine</Button>
          <Button size="sm" variant="secondary" type="button" onClick={() => { pending.current = null; setLoad({ ...load, settings: conflict }); setConflict(null); }}>Use theirs</Button>
        </div>
      ) : null}
      {saveError ? (
        <div role="alert" style={{ ...group, padding: 12, display: "flex", gap: 12, alignItems: "center" }}>
          <span style={{ fontSize: 13 }}>Couldn't save. Your change is still shown.</span>
          <Button size="sm" variant="secondary" type="button" onClick={() => void save(settings, settings.revision)}>Try again</Button>
        </div>
      ) : null}
      <WorkspaceGroups workspace={workspace} settings={settings} readOnly={readOnly} change={change} />
      </>}
    </section>
  );
}

type Change = (patch: Partial<Pick<SlackRouteSettings, "connectDm">> & { route?: [SlackRoute, boolean] }) => void;

/** Workspace group (3141:87783) and Routes group (3141:87812). */
function WorkspaceGroups({ workspace, settings, readOnly, change }: { workspace: SlackWorkspaceSummary; settings: SlackRouteSettings; readOnly: boolean; change: Change }) {
  return (
    <>
        <h4 className="ms-slack-settings-heading">Workspace</h4>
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
        <h4 className="ms-slack-settings-heading">Routes</h4>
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

/** Unavailable (hidden), loading (skeleton after 150 ms), error and empty are designed states. */
function PanelStatus({ state, showSkeleton, onRetry }: { state: "loading" | "unavailable" | "error" | "empty"; showSkeleton: boolean; onRetry: () => void }) {
  if (state === "unavailable") return null;
  if (state === "loading") return showSkeleton ? <section aria-label="Slack" aria-busy="true" style={{ ...group, height: 120 }} /> : null;
  if (state === "error") {
    return (
      <section aria-label="Slack" style={{ ...group, padding: 16 }}>
        <p style={{ margin: 0, fontSize: 13 }} role="alert">Slack settings are unavailable right now.</p>
        <Button size="sm" variant="secondary" type="button" onClick={onRetry} style={{ marginTop: 8 }}>Try again</Button>
      </section>
    );
  }
  return (
    <section aria-label="Slack" style={{ ...group, padding: 16 }}>
      <p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>Slack</p>
      <p style={muted}>Slack isn't installed for your organization yet. An org admin can install it to let people @mention Matrix.</p>
    </section>
  );
}
