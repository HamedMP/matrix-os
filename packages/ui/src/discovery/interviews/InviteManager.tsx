import { useCallback, useEffect, useState } from "react";
import { Bell, Mail } from "lucide-react";
import { INTERVIEW_LIMITS, remindEligibility, type Interview, type InvitationBatch, type InvitationCounts, type InvitationRow, type InvitationStatus } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { StatusPill, type PillTone } from "../primitives/StatusPill.js";
import { chunks, parseEmails } from "./invite-parsing.js";

const STATUS: Record<InvitationStatus, { label: string; tone: PillTone }> = {
  invited: { label: "Invited", tone: "neutral" },
  in_progress: { label: "In progress", tone: "warning" },
  done: { label: "Done", tone: "success" },
  declined: { label: "Declined", tone: "danger" },
  abandoned: { label: "Abandoned", tone: "warning" },
  expired: { label: "Expired", tone: "neutral" },
};

function summary(counts: InvitationCounts): string {
  const parts = [`${counts.done} done`, `${counts.in_progress} in progress`];
  if (counts.declined) parts.push(`${counts.declined} declined`);
  if (counts.abandoned) parts.push(`${counts.abandoned} abandoned`);
  return parts.join(" · ");
}

function progressLine(row: InvitationRow): string {
  if (row.progress) return row.progress;
  const day = new Date(row.invitedAt).toLocaleDateString("en-US", { weekday: "short" });
  if (row.status === "declined") return "Said no to recording";
  return row.lastRemindedAt ? `Invited ${day} · reminded ${row.remindCount}×` : `Invited ${day}`;
}

/** 78.3 Invite tab: email invites, then each person's status by name (never their content). */
export function InviteManager({ client, programmeId, interview, teams, now, changeSeq = 0 }: { client: DiscoveryClient; programmeId: string; interview: Interview; teams: readonly string[]; now: () => number; changeSeq?: number }) {
  const [rows, setRows] = useState<InvitationRow[] | null>(null);
  const [counts, setCounts] = useState<InvitationCounts | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const list = await client.invitations.list(programmeId, interview.id, signal);
      setRows(list.items);
      setCounts(list.counts);
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(messageOf(cause));
    }
  }, [client, programmeId, interview.id]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, changeSeq]);

  /** Runs a write and reloads; resolves false (with the error shown) when it failed. */
  const act = async (work: () => Promise<string>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await work());
      return true;
    } catch (cause: unknown) {
      setError(messageOf(cause));
      return false;
    } finally {
      await load();
      setBusy(false);
    }
  };

  /** Sends in request-sized chunks; returns the people that were not sent (empty on success). */
  const send = async (batch: InvitationBatch): Promise<InvitationBatch["people"]> => {
    const parts = chunks(batch.people);
    let sentParts = 0;
    let added = 0;
    let already = 0;
    let delivered = 0;
    let notDelivered = 0;
    await act(async () => {
      for (const people of parts) {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sequential on purpose: a failed part stops the rest and its addresses stay in the field
        const result = await client.invitations.send(programmeId, interview.id, { ...batch, people });
        added += result.added;
        already += result.alreadyInvited;
        delivered += result.delivered;
        notDelivered += result.notDelivered;
        sentParts += 1;
      }
      const head = already ? `${added} invited · ${already} already had an invite` : `${added} invited`;
      return `${head}${deliveryNote(delivered, notDelivered)}`;
    });
    return parts.slice(sentParts).flat();
  };
  const remind = (ids: string[]) => act(async () => {
    let reminded = 0;
    let delivered = 0;
    let notDelivered = 0;
    let deliveryUnconfirmed = 0;
    for (const part of chunks(ids)) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sequential on purpose: one bounded request at a time, stop at the first failure
      const result = await client.invitations.remind(programmeId, interview.id, part);
      reminded += result.reminded.length;
      delivered += result.delivered;
      notDelivered += result.notDelivered;
      deliveryUnconfirmed += result.skipped.filter(({ reason }) => reason === "delivery_unknown").length;
    }
    const messages: string[] = [];
    if (reminded) messages.push(`Reminded ${reminded} ${reminded === 1 ? "person" : "people"}${deliveryNote(delivered, notDelivered)}`);
    if (deliveryUnconfirmed) messages.push(`Delivery could not be confirmed for ${deliveryUnconfirmed} ${deliveryUnconfirmed === 1 ? "person" : "people"}.`);
    return messages.join(" · ") || "Nobody could be reminded yet";
  }).then(() => undefined);

  return (
    <div className="mdisc-invite">
      <EmailInvitesCard interview={interview} teams={teams} invitedCount={rows?.length ?? null} busy={busy} onSend={send} />
      {notice ? <p className="mdisc-muted" role="status">{notice}</p> : null}
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      <InvitationsCard rows={rows} counts={counts} busy={busy} now={now} onRemind={remind} />
    </div>
  );
}

/** Says what actually went out: invitations are always saved, but sending needs a mailer or inbox (Codex P0-5). */
function deliveryNote(delivered: number, notDelivered: number): string {
  if (notDelivered === 0) return "";
  if (delivered === 0) return " · saved, not sent: delivery is not set up on this computer yet";
  return ` · ${delivered} sent, ${notDelivered} not sent`;
}

function messageOf(cause: unknown): string {
  return cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.";
}

function defaultMessage(interview: Interview): string {
  const { interviewer, title } = interview.draft;
  return `Hi all, ${interviewer.name} will ask you about ${title || "how the work gets done"}. It takes about ${interviewer.maxMinutes} minutes. You see the transcript before anyone else does.`;
}

function EmailInvitesCard({ interview, teams, invitedCount, busy, onSend }: {
  interview: Interview; teams: readonly string[]; invitedCount: number | null; busy: boolean; onSend: (batch: InvitationBatch) => Promise<InvitationBatch["people"]>;
}) {
  const [emails, setEmails] = useState("");
  const [team, setTeam] = useState(teams[0] ?? "");
  const [role, setRole] = useState("");
  const [message, setMessage] = useState(() => defaultMessage(interview));
  const [due, setDue] = useState("");
  const parsed = parseEmails(emails);
  const published = interview.status === "published";
  const count = parsed.valid.length;
  const submit = async () => {
    const unsent = await onSend({ people: parsed.valid.map((email) => ({ kind: "external" as const, email, roleLabel: role.trim(), teamLabel: team })), message, dueAt: due || null });
    // Keep whatever was not sent, so a failure never erases addresses.
    setEmails(unsent.map((p) => (p.kind === "external" ? p.email : "")).filter(Boolean).join(", "));
  };
  return (
    <section className="mdisc-card">
      <h3>Email invites {invitedCount !== null ? <span className="mdisc-muted">{invitedCount} {invitedCount === 1 ? "person" : "people"}</span> : null}</h3>
      {!published ? <p className="mdisc-muted">Publish the interview to invite people.</p> : null}
      <label className="mdisc-field"><span>Email addresses</span>
        <textarea rows={2} value={emails} disabled={!published || busy} placeholder="jonas.berg@acme.example, maya.lind@acme.example" onChange={(e) => setEmails(e.target.value)} />
      </label>
      {parsed.invalid.length ? <p className="mdisc-error">Check {parsed.invalid.slice(0, 3).join(", ")}{parsed.invalid.length > 3 ? ` and ${parsed.invalid.length - 3} more` : ""}.</p> : null}
      <div className="mdisc-two">
        <label className="mdisc-field"><span>Team</span>
          <select value={team} disabled={!published} onChange={(e) => setTeam(e.target.value)}>{teams.map((t) => <option key={t} value={t}>{t}</option>)}</select>
        </label>
        <label className="mdisc-field"><span>Role</span><input value={role} disabled={!published} maxLength={60} placeholder="Accounts payable" onChange={(e) => setRole(e.target.value)} /></label>
      </div>
      <label className="mdisc-field"><span>Personal message</span>
        <textarea rows={3} value={message} disabled={!published} maxLength={INTERVIEW_LIMITS.messageMax} onChange={(e) => setMessage(e.target.value)} />
      </label>
      <div className="mdisc-invite-foot">
        <label className="mdisc-field mdisc-inline"><span>Due</span><input type="date" value={due} disabled={!published} onChange={(e) => setDue(e.target.value)} /></label>
        <button type="button" className="mdisc-button mdisc-button-dark mdisc-push" disabled={!published || busy || count === 0 || parsed.invalid.length > 0} onClick={() => void submit()}>
          <Mail size={14} aria-hidden="true" /> {count ? `Send ${count} ${count === 1 ? "invite" : "invites"}` : "Send invites"}
        </button>
      </div>
    </section>
  );
}

function InvitationsCard({ rows, counts, busy, now, onRemind }: { rows: InvitationRow[] | null; counts: InvitationCounts | null; busy: boolean; now: () => number; onRemind: (ids: string[]) => Promise<void> }) {
  const at = new Date(now());
  const eligible = (rows ?? []).filter((row) => remindEligibility(row, at) === "ok");
  return (
    <section className="mdisc-card">
      <header className="mdisc-card-head">
        <h3>Invitations</h3>
        {counts && rows?.length ? <span className="mdisc-muted">{summary(counts)}</span> : null}
        {eligible.length ? <button type="button" className="mdisc-button mdisc-push" disabled={busy} onClick={() => void onRemind(eligible.map((row) => row.id))}><Bell size={14} aria-hidden="true" /> Remind {eligible.length} {eligible.length === 1 ? "person" : "people"}</button> : null}
      </header>
      {rows === null ? null : rows.length === 0 ? (
        <p className="mdisc-muted">No answers yet. Share the link or send invites. Answers show up here.</p>
      ) : (
        <ul className="mdisc-invitations">
          {rows.map((row) => (
            <li key={row.id}>
              <span className="mdisc-rabbit-text"><strong>{row.participant.displayName}</strong><span className="mdisc-muted">{[row.participant.roleLabel, row.participant.teamLabel].filter(Boolean).join(" · ")}</span></span>
              <span className="mdisc-muted">{progressLine(row)}</span>
              <StatusPill tone={STATUS[row.status].tone}>{STATUS[row.status].label}</StatusPill>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
