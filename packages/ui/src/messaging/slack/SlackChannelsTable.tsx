import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { SLACK_CHANNELS_EMPTY, type SlackChannelRouteRow } from "@matrix-os/contracts";
import { MessagingRequestError, type MessagingClient } from "../messaging-client.js";
import { Button } from "../../Button.js";
import { Input } from "../../Input.js";
import { MessagingSelect, type MessagingSelectOption } from "../MessagingSelect.js";

/**
 * Spec 2795 B3 (R-S10), Figma 42.3 (3141:88153): channels the bot is in, what each runs on, its
 * route-3 tool grants and who can ask. Admins change a route in place (revision-checked, keep mine /
 * use theirs on a conflict) and add or remove grants; everyone else reads. Pages of 50.
 */
type Route = SlackChannelRouteRow["route"];
export const RUNS_ON: Record<Route, string> = { project: "Project computer", org_agent: "Org agent computer", disabled: "Not enabled", unbound: "Not bound" };
const cell: CSSProperties = { padding: "10px 12px", fontSize: 13, textAlign: "left", verticalAlign: "middle" };
const head: CSSProperties = { ...cell, fontSize: 11, fontWeight: 500, textTransform: "uppercase", letterSpacing: 0.4, color: "var(--matrix-muted-fg, var(--muted-foreground))" };
const chip: CSSProperties = { display: "inline-flex", gap: 4, alignItems: "center", fontSize: 11, padding: "1px 6px", borderRadius: 5, background: "var(--matrix-muted, #f1f1f1)", marginRight: 4 };

type Load = { state: "loading" } | { state: "error" } | { state: "ready"; rows: SlackChannelRouteRow[]; nextCursor: string | null; canEdit: boolean; generation: number };

function RouteCell({ row, canEdit, onChange }: { row: SlackChannelRouteRow; canEdit: boolean; onChange: (route: "org_agent" | "disabled" | "unbound") => void }) {
  if (!canEdit) return <span>{RUNS_ON[row.route]}</span>;
  const label = `Runs on for #${row.name ?? row.channelId}`;
  // A project-bound channel can be turned off (and back on) without removing its project binding.
  if (row.projectBound || row.route === "project") {
    return <MessagingSelect label={label} value={row.route === "disabled" ? "disabled" : "unbound"}
      options={[{ value: "unbound", label: RUNS_ON.project }, { value: "disabled", label: RUNS_ON.disabled }]}
      onChange={(value) => onChange(value as "disabled" | "unbound")} />;
  }
  // The org agent computer (route 3) is not built yet, so it is never offered; a channel that already has it
  // shows it as its current value, so an admin can move it away.
  const options = [
    ...(row.route === "org_agent" ? [{ value: "org_agent", label: `${RUNS_ON.org_agent} (not available yet)` }] : []),
    { value: "disabled", label: RUNS_ON.disabled }, { value: "unbound", label: RUNS_ON.unbound },
  ];
  return <MessagingSelect label={label} value={row.route} options={options}
    onChange={(value) => onChange(value as "org_agent" | "disabled" | "unbound")} />;
}

function GrantsCell({ row, canEdit, onAdd, onRemove }: { row: SlackChannelRouteRow; canEdit: boolean; onAdd: (grantId: string) => void; onRemove: (grantId: string) => void }) {
  const [draft, setDraft] = useState("");
  if (row.route === "disabled") return <span>—</span>;
  return (
    <span>
      {row.grants.map((grant) => (
        <span key={grant.grantId} style={chip}>
          {`${grant.grantId} ${grant.access}`}
          {canEdit ? <Button size="sm" variant="secondary" type="button" aria-label={`Remove ${grant.grantId} from #${row.name ?? row.channelId}`} onClick={() => onRemove(grant.grantId)}>×</Button> : null}
        </span>
      ))}
      {canEdit && row.route === "org_agent" ? (
        <form style={{ display: "inline-flex", gap: 4 }} onSubmit={(event) => { event.preventDefault(); if (/^[a-z0-9][a-z0-9_-]{0,63}$/.test(draft)) { onAdd(draft); setDraft(""); } }}>
          <Input aria-label={`Add a read grant to #${row.name ?? row.channelId}`} placeholder="integration" value={draft} maxLength={64}
            onChange={(event) => setDraft(event.target.value.toLowerCase())} style={{ width: 96, fontSize: 12 }} />
        </form>
      ) : null}
    </span>
  );
}

export function SlackChannelsTable({ client, teamId, loadProjects }: {
  client: MessagingClient; teamId: string; loadProjects?: () => Promise<MessagingSelectOption[]>;
}) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [conflict, setConflict] = useState<{ channelId: string; generation: number; route: "org_agent" | "disabled" | "unbound" } | null>(null);
  const [failed, setFailed] = useState(false);
  const [grantsChanged, setGrantsChanged] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const page = await client.slack.channels.list(teamId);
      setLoad({ state: "ready", rows: page.channels, nextCursor: page.nextCursor, canEdit: page.canEdit, generation: page.generation });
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
      if (page.generation !== load.generation) { setConflict(null); await refresh(); return; }
      setLoad({ ...load, rows: [...load.rows, ...page.channels], nextCursor: page.nextCursor });
    } catch (error: unknown) {
      console.warn("[messaging] more Slack channels unavailable", error instanceof Error ? error.name : "UnknownError");
      setFailed(true);
    }
  };
  const patchRow = (channelId: string, patch: Partial<SlackChannelRouteRow>) =>
    setLoad((current) => current.state === "ready" ? { ...current, rows: current.rows.map((row) => row.channelId === channelId ? { ...row, ...patch } : row) } : current);

  const changeRoute = async (row: SlackChannelRouteRow, route: "org_agent" | "disabled" | "unbound", baseRevision = row.revision) => {
    if (load.state !== "ready") return;
    const projectBound = row.projectBound || row.route === "project";
    patchRow(row.channelId, { projectBound, route: route === "unbound" && projectBound ? "project" : route });
    setFailed(false);
    try {
      const result = await client.slack.channels.setRoute(teamId, row.channelId, { route, baseRevision, generation: load.generation });
      if (result === "conflict") { setConflict({ channelId: row.channelId, generation: load.generation, route }); return; }
      setConflict(null);
      patchRow(row.channelId, { revision: baseRevision + 1 });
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
        if (latest.generation !== conflict.generation || load.state !== "ready" || load.generation !== conflict.generation) {
          setConflict(null); setGrantsChanged(true); await refresh(); return;
        }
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
    if (load.state !== "ready") return;
    setFailed(false);
    setGrantsChanged(false);
    try {
      // Every grant write carries the channel revision this table holds (R-X2).
      const result = add ? await client.slack.grants.set(teamId, row.channelId, grantId, "read", row.revision, load.generation)
        : await client.slack.grants.remove(teamId, row.channelId, grantId, row.revision, load.generation);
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
      <p style={{ fontSize: 12, color: "var(--matrix-muted-fg, var(--muted-foreground))", margin: "0 0 12px" }}>
        Project channels run on their project’s computer. Unbound channels are unavailable until the org agent computer is enabled.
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
      <table style={{ width: "100%", borderCollapse: "collapse", border: "1px solid var(--matrix-border, var(--border))", borderRadius: 12 }}>
        <thead><tr><th style={head}>Channel</th><th style={head}>Runs on</th><th style={head}>Tool grants</th><th style={head}>Who can ask</th></tr></thead>
        <tbody>
          {load.rows.map((row) => (
            <tr key={`${load.generation}:${row.channelId}`} style={{ borderTop: "1px solid var(--matrix-border, var(--border))" }}>
              <td style={{ ...cell, fontWeight: 500 }}>{`# ${row.name ?? row.channelId}`}</td>
              <td style={cell}>
                <RouteCell row={row} canEdit={load.canEdit} onChange={(route) => void changeRoute(row, route)} />
                {load.canEdit && row.route === "unbound" && loadProjects ? (
                  <SlackProjectBinding row={row} loadProjects={loadProjects} onBind={async (scopeId) => {
                    const revision = await client.slack.channels.bindProject(teamId, row.channelId, {
                      scopeId, generation: load.generation, baseRevision: row.revision,
                    });
                    patchRow(row.channelId, { route: "project", projectBound: true, revision });
                  }} onConflict={() => { setGrantsChanged(true); void refresh(); }} />
                ) : null}
              </td>
              <td style={cell}><GrantsCell row={row} canEdit={load.canEdit} onAdd={(id) => void grant(row, id, true)} onRemove={(id) => void grant(row, id, false)} /></td>
              <td style={cell}>{row.route === "disabled" ? "—" : row.whoCanAsk === "group" ? "One group" : "Channel members"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {load.nextCursor ? <Button size="sm" variant="secondary" type="button" onClick={() => void more()} style={{ marginTop: 8 }}>Load more channels</Button> : null}
    </section>
  );
}

function SlackProjectBinding({ row, loadProjects, onBind, onConflict }: {
  row: SlackChannelRouteRow;
  loadProjects: () => Promise<MessagingSelectOption[]>;
  onBind: (scopeId: string) => Promise<void>;
  onConflict: () => void;
}) {
  const [choices, setChoices] = useState<MessagingSelectOption[] | null>(null);
  const [selection, setSelection] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const name = `#${row.name ?? row.channelId}`;
  const open = async () => {
    setPending(true);
    setError(false);
    try { setChoices(await loadProjects()); }
    catch (failure: unknown) {
      console.warn("[messaging] Slack project choices unavailable", failure instanceof Error ? failure.name : "UnknownError");
      setError(true);
    } finally { setPending(false); }
  };
  const bind = async () => {
    setPending(true);
    setError(false);
    try { await onBind(selection); }
    catch (failure: unknown) {
      if (failure instanceof MessagingRequestError && failure.status === 409) {
        setChoices(null);
        setSelection("");
        onConflict();
      } else {
        console.warn("[messaging] Slack project binding failed", failure instanceof Error ? failure.name : "UnknownError");
        setError(true);
      }
    } finally { setPending(false); }
  };
  return (
    <div style={{ marginTop: 6 }}>
      {choices ? (
        <>
          {choices.length ? (
            <>
              <p>Choose a project for {name}.</p>
              <MessagingSelect label={`Project for ${name}`} value={selection} options={choices} onChange={setSelection} disabled={pending} />
              <p>Matrix can reply to channel members in {name}.</p>
              <Button size="sm" type="button" disabled={!selection || pending} onClick={() => void bind()}>Bind and allow replies</Button>
            </>
          ) : <p>No shared projects you manage in this organization.</p>}
          <Button size="sm" variant="secondary" type="button" disabled={pending}
            onClick={() => { setChoices(null); setSelection(""); setError(false); }}>Cancel</Button>
        </>
      ) : <Button size="sm" variant="secondary" type="button" disabled={pending}
        aria-label={`Bind project to ${name}`} onClick={() => void open()}>Bind project</Button>}
      {error ? <p role="alert">Couldn't {choices ? "bind the project" : "load projects"}. Try again.</p> : null}
    </div>
  );
}
