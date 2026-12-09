import { useEffect, useMemo, useState } from "react";
import type { ComputerClient, MatrixClient } from "@matrix-os/client";
import { EmployeeMailbox } from "../rabbits/EmployeeMailbox.js";
import { Pill } from "../studio/primitives/Pill.js";
import { isRabbitEmployee, type RabbitProfile, type RabbitSummary } from "@matrix-os/contracts/rabbits";
import { Button } from "../Button.js";
import type { OrgMembershipEventSource } from "./useTeamRoster.js";

/** Supplied only with an authorized route to the organization's record computer. */
export interface TeamEmployeeRecordComputer {
  organizationId: string;
  /** Slot containing the bound record, which may differ from the rabbit’s work computer. */
  slot: string;
  /** Opaque renderer identity that changes on session replacement. */
  sessionKey: string;
  client: Pick<MatrixClient, "computer">;
}

type ReadResult =
  | { kind: "loading" } | { kind: "failed" }
  | { kind: "list"; rabbits: RabbitSummary[]; nextCursor: string | null }
  | { kind: "profile"; profile: RabbitProfile };

function employeeRecord(rabbit: RabbitSummary): boolean {
  return rabbit.scope === "org" && rabbit.employee && isRabbitEmployee(rabbit);
}

function EmployeeRead({ employees, mailbox, organizationId, cursor, rabbitId, onPage, onSelect, onRetry }: {
  employees: ComputerClient["rabbits"]["employees"];
  mailbox?: ComputerClient["rabbits"]["mailbox"];
  organizationId: string;
  cursor: string | null;
  rabbitId: string | null;
  onPage(cursor: string | null): void;
  onSelect(rabbitId: string | null): void;
  onRetry(): void;
}) {
  const [result, setResult] = useState<ReadResult>({ kind: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    async function read(): Promise<ReadResult> {
      if (rabbitId) {
        const { profile } = await employees.profile({ organizationId, rabbitId }, options);
        return profile.rabbitId === rabbitId && employeeRecord(profile) ? { kind: "profile", profile } : { kind: "failed" };
      }
      const page = await employees.list({ organizationId, limit: 50, ...(cursor ? { cursor } : {}) }, options);
      return { kind: "list", rabbits: page.rabbits.filter(employeeRecord), nextCursor: page.nextCursor };
    }
    void read().then(value => {
      if (!controller.signal.aborted) setResult(value);
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[team] employee read unavailable", error instanceof Error ? error.name : "UnknownError");
      setResult({ kind: "failed" });
    });
    return () => controller.abort();
  }, [employees, organizationId, cursor, rabbitId]);

  if (result.kind === "loading") return <p role="status">Loading rabbits…</p>;
  if (result.kind === "failed") return <div role="status">Rabbits unavailable <Button tone="studio" variant="outline" size="sm" onClick={onRetry}>Retry</Button></div>;
  if (result.kind === "profile") {
    const { profile } = result;
    return <article aria-label={profile.name}>
      <h3>{profile.name}</h3>
      <p><Pill>Employee</Pill> {profile.role}</p>
      <dl>
        <dt>Computer</dt><dd>{profile.home.label}</dd>
        {profile.workIdentity?.email && <><dt>Work email</dt><dd>{profile.workIdentity.email}</dd></>}
        {profile.workIdentity?.slack && <><dt>Slack</dt><dd>{profile.workIdentity.slack}</dd></>}
      </dl>
      {mailbox && <EmployeeMailbox name={profile.name} api={mailbox} rabbitId={profile.rabbitId} organizationId={organizationId} />}
    </article>;
  }
  return <>
    {result.rabbits.length ? <ul>
      {result.rabbits.map(rabbit => <li key={rabbit.rabbitId}>
        <Button tone="studio" variant="ghost" onClick={() => onSelect(rabbit.rabbitId)}>{rabbit.name}</Button>
        <Pill>Employee</Pill> {rabbit.role}
      </li>)}
    </ul> : <p>No employee rabbits</p>}
    {cursor && <Button tone="studio" size="sm" variant="outline" onClick={() => onPage(null)}>First page</Button>}
    {result.nextCursor && <Button tone="studio" size="sm" variant="outline" onClick={() => onPage(result.nextCursor)}>Next page</Button>}
  </>;
}

export function TeamEmployeePanel({ source, events }: { source: TeamEmployeeRecordComputer; events?: OrgMembershipEventSource }) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [rabbitId, setRabbitId] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const { client, slot, organizationId } = source;
  const rabbits = useMemo(() => client.computer(slot).rabbits, [client, slot]);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    const unsubscribe = events?.subscribe(event => { if (event.organizationId === organizationId) refresh(); });
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => { unsubscribe?.(); window.removeEventListener("focus", refresh); window.clearInterval(timer); };
  }, [events, organizationId]);
  return <section aria-label="Rabbits">
    <h2>Rabbits</h2>
    {rabbitId && <Button tone="studio" size="sm" variant="outline" onClick={() => setRabbitId(null)}>Back</Button>}
    <EmployeeRead key={JSON.stringify([cursor, rabbitId, revision])} employees={rabbits.employees} mailbox={rabbits.mailbox} organizationId={organizationId}
      cursor={cursor} rabbitId={rabbitId} onPage={setCursor} onSelect={setRabbitId} onRetry={() => setRevision(value => value + 1)} />
  </section>;
}
