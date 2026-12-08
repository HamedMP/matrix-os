import { useCallback, useEffect, useState } from "react";
import { Bell, Mail } from "lucide-react";
import type { QuestionnairePeopleSchema } from "@matrix-os/contracts/discovery";
import type { z } from "zod/v4";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { chunks, parseEmails } from "../interviews/invite-parsing.js";

type People = z.infer<typeof QuestionnairePeopleSchema>;
type Outcome = { notice: string | null; error: string | null };
const STATUS = { not_started: "Not started", in_progress: "In progress", done: "Done" } as const;

function deliveryNote(delivered: number, notDelivered: number): string {
  if (notDelivered === 0) return "";
  if (delivered === 0) return " · saved, not sent: delivery is not set up on this computer yet";
  return ` · ${delivered} sent, ${notDelivered} not sent`;
}

const messageOf = (cause: unknown) => (cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");

/** Sends invites in request-sized parts; returns the outcome and the addresses not sent. */
async function sendInvites(client: DiscoveryClient, programmeId: string, questionnaireId: string, emails: string[], team: string): Promise<Outcome & { unsent: string[] }> {
  const parts = chunks(emails);
  const totals = { added: 0, already: 0, delivered: 0, notDelivered: 0 };
  let sent = 0;
  try {
    for (const part of parts) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sequential on purpose: a failed part stops the rest and its addresses stay in the field
      const result = await client.questionnaires.invite(programmeId, questionnaireId, part.map((email) => ({ kind: "external" as const, email, roleLabel: "", teamLabel: team })));
      totals.added += result.added;
      totals.already += result.alreadyInvited;
      totals.delivered += result.delivered;
      totals.notDelivered += result.notDelivered;
      sent += 1;
    }
    const head = totals.already ? `${totals.added} invited · ${totals.already} already had an invite` : `${totals.added} invited`;
    return { notice: `${head}${deliveryNote(totals.delivered, totals.notDelivered)}`, error: null, unsent: [] };
  } catch (cause: unknown) {
    return { notice: null, error: messageOf(cause), unsent: parts.slice(sent).flat() };
  }
}

/** Reminds in request-sized parts. */
async function sendReminders(client: DiscoveryClient, programmeId: string, questionnaireId: string, invitationIds: string[]): Promise<Outcome> {
  const totals = { reminded: 0, delivered: 0, notDelivered: 0 };
  try {
    for (const part of chunks(invitationIds)) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sequential on purpose: one bounded request at a time, stop at the first failure
      const result = await client.questionnaires.remind(programmeId, questionnaireId, part);
      totals.reminded += result.reminded.length;
      totals.delivered += result.delivered;
      totals.notDelivered += result.notDelivered;
    }
    const { reminded } = totals;
    return { notice: reminded ? `Reminded ${reminded} ${reminded === 1 ? "person" : "people"}${deliveryNote(totals.delivered, totals.notDelivered)}` : "Nobody could be reminded yet", error: null };
  } catch (cause: unknown) {
    return { notice: null, error: messageOf(cause) };
  }
}

function InviteBox({ teams, busy, onInvite }: { teams: readonly string[]; busy: boolean; onInvite: (emails: string[], team: string) => Promise<string[]> }) {
  const [emails, setEmails] = useState("");
  const [team, setTeam] = useState(teams[0] ?? "");
  const parsed = parseEmails(emails);
  const submit = async () => {
    const unsent = await onInvite(parsed.valid, team);
    // Keep whatever was not sent, so a failure never erases addresses.
    setEmails(unsent.join(", "));
  };
  return (
    <>
      <div className="mdisc-inline-add">
        <input aria-label="Invite by email" value={emails} disabled={busy} placeholder="maya.lind@acme.example, jonas.berg@acme.example" onChange={(e) => setEmails(e.target.value)} />
        <select aria-label="Team" value={team} disabled={busy} onChange={(e) => setTeam(e.target.value)}>{teams.map((t) => <option key={t} value={t}>{t}</option>)}</select>
        <button type="button" className="mdisc-button" disabled={busy || parsed.valid.length === 0 || parsed.invalid.length > 0} onClick={() => void submit()}><Mail size={14} aria-hidden="true" /> Invite {parsed.valid.length || ""}</button>
      </div>
      {parsed.invalid.length ? <p className="mdisc-error">Check {parsed.invalid.slice(0, 3).join(", ")}{parsed.invalid.length > 3 ? ` and ${parsed.invalid.length - 3} more` : ""}.</p> : null}
    </>
  );
}

function PeopleList({ people }: { people: People }) {
  if (!people.items.length) return <p className="mdisc-muted">Nobody invited yet. Invite people by email, or share the questionnaire with your team.</p>;
  return (
    <ul className="mdisc-invitations">
      {people.items.map((p) => (
        <li key={p.participantId}>
          <span className="mdisc-rabbit-text"><strong>{p.displayName}</strong><span className="mdisc-muted">{[p.roleLabel, p.teamLabel].filter(Boolean).join(" · ")}</span></span>
          <span className="mdisc-muted">{p.answered} of {p.total} answered</span>
          <span className={`mdisc-pill ${p.status === "done" ? "mdisc-pill-success" : "mdisc-pill-warning"}`}>{STATUS[p.status]}</span>
        </li>
      ))}
    </ul>
  );
}

/** R16 people: who is invited and how far they got ("3 of 6 answered"), never what they answered. */
export function QuestionnairePeople({ client, programmeId, questionnaireId, teams, changed }: { client: DiscoveryClient; programmeId: string; questionnaireId: string; teams: readonly string[]; changed: () => void }) {
  const [people, setPeople] = useState<People | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>({ notice: null, error: null });

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await client.questionnaires.people(programmeId, questionnaireId, signal);
      if (!signal?.aborted) setPeople(next);
    } catch (cause: unknown) {
      if (!signal?.aborted) setOutcome({ notice: null, error: messageOf(cause) });
    }
  }, [client, programmeId, questionnaireId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const eligible = (people?.items ?? []).flatMap((p) => (p.remind === "ok" && p.invitationId ? [p.invitationId] : []));

  const invite = async (emails: string[], team: string) => {
    setBusy(true);
    try {
      const result = await sendInvites(client, programmeId, questionnaireId, emails, team);
      setOutcome(result);
      await load();
      changed();
      return result.unsent;
    } finally {
      setBusy(false);
    }
  };
  const remind = async () => {
    setBusy(true);
    try {
      setOutcome(await sendReminders(client, programmeId, questionnaireId, eligible));
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mdisc-card" aria-label="People">
      <header className="mdisc-card-head">
        <h3>People</h3>
        {people ? <span className="mdisc-muted">{people.counts.done} done · {people.counts.in_progress} in progress · {people.counts.not_started} not started</span> : null}
        {eligible.length ? <button type="button" className="mdisc-button mdisc-push" disabled={busy} onClick={() => void remind()}><Bell size={14} aria-hidden="true" /> Remind {eligible.length} {eligible.length === 1 ? "person" : "people"}</button> : null}
      </header>
      <InviteBox teams={teams} busy={busy} onInvite={invite} />
      {outcome.notice ? <p className="mdisc-muted" role="status">{outcome.notice}</p> : null}
      {outcome.error ? <p className="mdisc-error" role="alert">{outcome.error}</p> : null}
      {people ? <PeopleList people={people} /> : null}
    </section>
  );
}
