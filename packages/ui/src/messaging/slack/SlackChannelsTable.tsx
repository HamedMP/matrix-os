import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { SLACK_CHANNELS_EMPTY, type SlackChannelRouteRow } from "@matrix-os/contracts";
import type { MessagingClient } from "../messaging-client.js";
import { Button } from "../../Button.js";
import { Input } from "../../Input.js";
import { MessagingSelect } from "../MessagingSelect.js";
import { StudioInfoTip } from "../../studio/primitives/InfoTip.js";

/**
 * Spec 2795 B3 (R-S10), Figma 42.3 (3141:88153): channels the bot is in, what each runs on, its
 * route-3 tool grants and who can ask. Admins change a route in place (revision-checked, keep mine /
 * use theirs on a conflict) and add or remove grants; everyone else reads. Pages of 50.
 */
type Route = SlackChannelRouteRow["route"];
export const RUNS_ON: Record<Route, string> = { project: "Project computer", org_agent: "Org agent computer", disabled: "Not enabled", unbound: "Not bound" };
const cell: CSSProperties = { padding: "6px 12px", fontSize: 13, textAlign: "left", verticalAlign: "middle" };
const head: CSSProperties = { ...cell, fontSize: 11, fontWeight: 500, textTransform: "uppercase", letterSpacing: 0.4, color: "var(--studio-text-muted, var(--muted-foreground))" };
const chip: CSSProperties = { display: "inline-flex", gap: 4, alignItems: "center", fontSize: 11, padding: "1px 6px", borderRadius: 5, background: "var(--studio-surface-chrome, var(--muted))", marginRight: 4 };

type Load = { state: "loading" } | { state: "error" } | { state: "ready"; rows: SlackChannelRouteRow[]; nextCursor: string | null; canEdit: boolean };

function RouteCell({ row, canEdit, bound, onChange }: { row: SlackChannelRouteRow; canEdit: boolean; bound: boolean; onChange: (route: "org_agent" | "disabled" | "unbound") => void }) {
  if (!canEdit) return <span>{RUNS_ON[row.route]}</span>;
  const label = `Runs on for #${row.name ?? row.channelId}`;
  // A project-bound channel can be turned off (and back on) without removing its project binding.
  if (bound) {
    return <MessagingSelect tone="studio" label={label} value={row.route === "disabled" ? "disabled" : "unbound"}
      options={[{ value: "unbound", label: RUNS_ON.project }, { value: "disabled", label: RUNS_ON.disabled }]}
      onChange={(value) => onChange(value as "disabled" | "unbound")} />;
  }
  // A saved org agent route stays visible while route 3 is unavailable.
  const savedOrgAgentRoute = row.route === "org_agent";
  const options = [
    ...(savedOrgAgentRoute ? [{ value: "org_agent", label: RUNS_ON.org_agent, disabled: true }] : []),
    { value: "disabled", label: RUNS_ON.disabled }, { value: "unbound", label: RUNS_ON.unbound },
  ];
  return (
    <span className="ms-slack-channel-route">
      <MessagingSelect tone="studio" label={label} value={row.route} options={options}
        onChange={(value) => { if (value === "disabled" || value === "unbound") onChange(value); }} />
      {savedOrgAgentRoute ? (
        <StudioInfoTip label={`About the org agent computer for #${row.name ?? row.channelId}`}>
          The org agent computer route is not available yet. You can change this channel to another route.
        </StudioInfoTip>
      ) : null}
    </span>
  );
}

function GrantsCell({ row, canEdit, onAdd, onRemove }: { row: SlackChannelRouteRow; canEdit: boolean; onAdd: (grantId: string) => void; onRemove: (grantId: string) => void }) {
  const [draft, setDraft] = useState("");
  if (row.route === "disabled") return <span>—</span>;
  return (
    <span>
      {row.grants.map((grant) => (
        <span key={grant.grantId} className="ms-slack-grant" style={chip}>
          <span>{`${grant.grantId} ${grant.access}`}</span>
          {canEdit ? <Button tone="studio" size="sm" variant="ghost" type="button" aria-label={`Remove ${grant.grantId} from #${row.name ?? row.channelId}`} onClick={() => onRemove(grant.grantId)}>×</Button> : null}
        </span>
      ))}
      {canEdit && row.route === "org_agent" ? (
        <form style={{ display: "inline-flex", gap: 4 }} onSubmit={(event) => { event.preventDefault(); if (/^[a-z0-9][a-z0-9_-]{0,63}$/.test(draft)) { onAdd(draft); setDraft(""); } }}>
          <Input tone="studio" aria-label={`Add a read grant to #${row.name ?? row.channelId}`} placeholder="integration" value={draft} maxLength={64}
            onChange={(event) => setDraft(event.target.value.toLowerCase())} style={{ width: 96, fontSize: 12 }} />
        </form>
      ) : null}
    </span>
  );
}

export function SlackChannelsTable({ client, teamId }: { client: MessagingClient; teamId: string }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [conflict, setConflict] = useState<{ channelId: string; route: "org_agent" | "disabled" | "unbound" } | null>(null);
  const [failed, setFailed] = useState(false);
  const [grantsChanged, setGrantsChanged] = useState(false);
  // Channels the server reported as project-bound keep that binding while disabled.
  const [projectBound, setProjectBound] = useState<ReadonlySet<string>>(new Set());

  const refresh = useCallback(async () => {
    try {
      const page = await client.slack.channels.list(teamId);
      setProjectBound(new Set(page.channels.filter((row) => row.route === "project").map((row) => row.channelId)));
      setLoad({ state: "ready", rows: page.channels, nextCursor: page.nextCursor, canEdit: page.canEdit });
    } catch (error: unknown) {
      console.warn("[messaging] Slack channels unavailable", error instanceof Error ? error.name : "UnknownError");
      setLoad({ state: "error" });
    }
  }, [client, teamId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const more = async () => {
    if (load.state !== "ready" || !load.nextCursor) return;
    try {
      const page = await client.slack.channels.list(teamId, load.nextCursor);
      setProjectBound((current) => new Set([...current, ...page.channels.filter((row) => row.route === "project").map((row) => row.channelId)]));
      setLoad({ ...load, rows: [...load.rows, ...page.channels], nextCursor: page.nextCursor });
    } catch (error: unknown) {
      console.warn("[messaging] more Slack channels unavailable", error instanceof Error ? error.name : "UnknownError");
      setFailed(true);
    }
  };
  const patchRow = (channelId: string, patch: Partial<SlackChannelRouteRow>) =>
    setLoad((current) => current.state === "ready" ? { ...current, rows: current.rows.map((row) => row.channelId === channelId ? { ...row, ...patch } : row) } : current);

  const changeRoute = async (row: SlackChannelRouteRow, route: "org_agent" | "disabled" | "unbound", baseRevision = row.revision) => {
    patchRow(row.channelId, { route });
    setFailed(false);
    try {
      const result = await client.slack.channels.setRoute(teamId, row.channelId, { route, baseRevision });
      if (result === "conflict") { setConflict({ channelId: row.channelId, route }); return; }
      setConflict(null);
      patchRow(row.channelId, { revision: baseRevision + 1, ...(route === "unbound" && projectBound.has(row.channelId) ? { route: "project" as const } : {}) });
    } catch (error: unknown) {
      console.warn("[messaging] Slack channel route save failed", error instanceof Error ? error.name : "UnknownError");
      setFailed(true);
    }
  };
  const keepMine = async () => {
    if (!conflict) return;
    // Follow pages (bounded) until the conflicted channel's latest revision is found.
    let cursor: string | null = null;
    try {
      for (let page = 0; page < 20; page++) {
        const latest = await client.slack.channels.list(teamId, cursor);
        const row = latest.channels.find((candidate) => candidate.channelId === conflict.channelId);
        if (row) { await changeRoute(row, conflict.route, row.revision); return; }
        if (!latest.nextCursor) break;
        cursor = latest.nextCursor;
      }
    } catch (error: unknown) {
      console.warn("[messaging] Slack channels reload unavailable", error instanceof Error ? error.name : "UnknownError");
    }
    setConflict(null);
    setFailed(true);
  };
  const grant = async (row: SlackChannelRouteRow, grantId: string, add: boolean) => {
    setFailed(false);
    setGrantsChanged(false);
    try {
      // Every grant write carries the channel revision this table holds (R-X2).
      const result = add ? await client.slack.grants.set(teamId, row.channelId, grantId, "read", row.revision)
        : await client.slack.grants.remove(teamId, row.channelId, grantId, row.revision);
      // Changed elsewhere: nothing was written, so show what is there now instead of a merged guess.
      if (result === "conflict") { setGrantsChanged(true); await refresh(); return; }
      // The row changes only after the server confirms.
      patchRow(row.channelId, { revision: row.revision + 1,
        grants: add ? [...row.grants.filter((g) => g.grantId !== grantId), { grantId, access: "read" }] : row.grants.filter((g) => g.grantId !== grantId) });
    } catch (error: unknown) {
      console.warn("[messaging] Slack grant save failed", error instanceof Error ? error.name : "UnknownError");
      setFailed(true);
    }
  };

  if (load.state === "loading") return <p style={{ fontSize: 13 }} aria-busy="true">Loading channels…</p>;
  if (load.state === "error") {
    return (
      <div role="alert">
        <p style={{ fontSize: 13 }}>Slack channels are unavailable right now.</p>
        <Button size="sm" variant="secondary" type="button" onClick={() => void refresh()}>Try again</Button>
      </div>
    );
  }
  // An empty table is its own state, never "All channels bound".
  // Slack Connect channels are filtered per page, so an empty page can still have later pages.
  if (!load.rows.length && !load.nextCursor) return <p style={{ fontSize: 13 }}>{SLACK_CHANNELS_EMPTY}</p>;
  return (
    <section aria-label="Slack channels">
      <h4 className="ms-slack-settings-heading" style={{ marginBottom: 2 }}>Channels</h4>
      <p style={{ fontSize: 12, color: "var(--studio-text-muted, var(--muted-foreground))", margin: "0 0 8px" }}>
        Binding a channel to a project runs it on that project's computer. Unbound channels use the org agent computer with only the tools granted here.
      </p>
      {conflict ? (
        <div role="alert" style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
          <span style={{ fontSize: 13 }}>Changed elsewhere.</span>
          <Button size="sm" variant="secondary" type="button" onClick={() => void keepMine()}>Keep mine</Button>
          <Button size="sm" variant="secondary" type="button" onClick={() => { setConflict(null); void refresh(); }}>Use theirs</Button>
        </div>
      ) : null}
      {grantsChanged ? <p role="alert" style={{ fontSize: 12 }}>Changed elsewhere. This is the latest; make your change again.</p> : null}
      {failed ? <p role="alert" style={{ fontSize: 12 }}>Couldn't save. Your change is still shown; try again.</p> : null}
      <div className="ms-slack-channels-table">
        {/* Explicit roles preserve table navigation when narrow CSS restyles the rows. */}
        <table role="table" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th scope="col" style={head}>Channel</th><th scope="col" style={head}>Runs on</th><th scope="col" style={head}>Tool grants</th><th scope="col" style={head}>Who can ask</th></tr></thead>
          <tbody role="rowgroup">
            {load.rows.map((row) => (
              <tr key={row.channelId} role="row" style={{ borderTop: "1px solid var(--studio-border-default, var(--border))" }}>
                <td style={{ ...cell, fontWeight: 500 }}>{`# ${row.name ?? row.channelId}`}</td>
                <td style={cell}><span className="ms-slack-channel-mobile-label" aria-hidden="true">Runs on</span><RouteCell row={row} canEdit={load.canEdit} bound={projectBound.has(row.channelId)} onChange={(route) => void changeRoute(row, route)} /></td>
                <td style={cell}><span className="ms-slack-channel-mobile-label" aria-hidden="true">Tool grants</span><GrantsCell row={row} canEdit={load.canEdit} onAdd={(id) => void grant(row, id, true)} onRemove={(id) => void grant(row, id, false)} /></td>
                <td style={cell}><span className="ms-slack-channel-mobile-label" aria-hidden="true">Who can ask</span>{row.route === "disabled" ? "—" : row.whoCanAsk === "group" ? "One group" : "Channel members"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {load.nextCursor ? <Button size="sm" variant="secondary" type="button" onClick={() => void more()} style={{ marginTop: 8 }}>Load more channels</Button> : null}
    </section>
  );
}
