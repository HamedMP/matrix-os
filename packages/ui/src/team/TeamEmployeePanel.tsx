import { useEffect, useMemo, useRef, useState } from "react";
import type { ComputerClient, MatrixClient } from "@matrix-os/client";
import { ArrowLeft, AtSign, Mail, Rabbit } from "lucide-react";
import { MatrixClientError } from "@matrix-os/client";
import { SectionError, SectionLoading, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { AssignEmployee } from "./AssignEmployee.js";
import { EmployeeComputer } from "./EmployeeComputer.js";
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
  bundledIconForPath?(path: string): string | undefined;
}

type ReadResult =
  | { kind: "loading" } | { kind: "failed" }
  | { kind: "list"; rabbits: RabbitSummary[]; nextCursor: string | null }
  | { kind: "profile"; profile: RabbitProfile };

function employeeRecord(rabbit: RabbitSummary): boolean {
  return rabbit.scope === "org" && rabbit.employee && isRabbitEmployee(rabbit);
}

function EmployeeRead({ employees, source, revision, restoreFocus, cursor, rabbitId, onPage, onSelect, onRetry }: {
  source: TeamEmployeeRecordComputer;
  revision: number;
  restoreFocus: string | null;
  employees: ComputerClient["rabbits"]["employees"];
  cursor: string | null;
  rabbitId: string | null;
  onPage(cursor: string | null): void;
  onSelect(rabbitId: string | null): void;
  onRetry(): void;
}) {
  const { organizationId } = source;
  const [stale, setStale] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const row = useRef<HTMLButtonElement>(null);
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
      if (!controller.signal.aborted) { setStale(false); setResult(value); }
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[team] employee read unavailable", error instanceof Error ? error.name : "UnknownError");
      const transient = error instanceof MatrixClientError && ["offline", "timeout"].includes(error.code);
      if (transient) setStale(true);
      setResult(previous => transient && (previous.kind === "profile" || previous.kind === "list") ? previous : { kind: "failed" });
    });
    return () => controller.abort();
  }, [employees, organizationId, cursor, rabbitId, revision]);

  useEffect(() => {
    if (result.kind === "profile") title.current?.focus();
    if (result.kind === "list" && restoreFocus) row.current?.focus();
  }, [result.kind, restoreFocus]);
  const banner = stale ? <SectionStaleBanner text="Connection interrupted. Showing the last profile update." onRetry={onRetry} /> : null;
  if (result.kind === "loading") return <SectionLoading slow label="Loading employees" />;
  if (result.kind === "failed") return <SectionError title="Employees unavailable" onRetry={onRetry} />;
  if (result.kind === "profile") {
    const { profile } = result;
    return <article aria-label={profile.name}>
      <h3 ref={title} tabIndex={-1}>{profile.name}</h3>{banner}
      <p><Pill>Employee</Pill> {profile.role}</p>
      <dl className="employee-identities">
        {profile.workIdentity?.email && <div><dt><Mail size={14} aria-hidden />Work email</dt><dd>{profile.workIdentity.email}</dd></div>}
        {profile.workIdentity?.slack && <div><dt><AtSign size={14} aria-hidden />Slack</dt><dd>{profile.workIdentity.slack}</dd></div>}
      </dl>
      <EmployeeComputer source={source} profile={profile} onChanged={onRetry} />
      <EmployeeMailbox name={profile.name} api={source.client.computer(source.slot).rabbits.mailbox} rabbitId={profile.rabbitId} organizationId={source.organizationId} />
    </article>;
  }
  const assign = <AssignEmployee source={source} onAssigned={onSelect} />;
  return <>
    {banner}
    {result.rabbits.length ? <ul className="team-employees">
      {result.rabbits.map(rabbit => <li className="team-roster-card" key={rabbit.rabbitId}>
        <span className="team-avatar team-employee-avatar"><Rabbit aria-hidden size={18} /></span>
        <Button tone="studio" variant="ghost" ref={restoreFocus === rabbit.rabbitId ? row : undefined} onClick={() => onSelect(rabbit.rabbitId)}>{rabbit.name}</Button>
        <Pill>{rabbit.role}</Pill>
      </li>)}
    </ul> : <EmptyState actions={assign} icon={Rabbit} title="No employees yet" description="Assign a rabbit with a work role and inbox to this organization." />}
    {result.rabbits.length > 0 && assign}
    {cursor && <Button tone="studio" size="sm" variant="outline" onClick={() => onPage(null)}>First page</Button>}
    {result.nextCursor && <Button tone="studio" size="sm" variant="outline" onClick={() => onPage(result.nextCursor)}>Next page</Button>}
  </>;
}

export function TeamEmployeePanel({ source, events }: { source: TeamEmployeeRecordComputer; events?: OrgMembershipEventSource }) {
  const lastSelected = useRef<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [rabbitId, setRabbitId] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const { client, slot, organizationId } = source;
  const employees = useMemo(() => client.computer(slot).rabbits.employees, [client, slot]);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    const unsubscribe = events?.subscribe(event => { if (event.organizationId === organizationId) refresh(); });
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => { unsubscribe?.(); window.removeEventListener("focus", refresh); window.clearInterval(timer); };
  }, [events, organizationId]);
  return <section className="team-column team-employee-panel ph-no-capture" aria-label="Employees">
    <h2>AI employees</h2>
    {rabbitId && <Button tone="studio" size="sm" className="team-employee-back" variant="ghost" onClick={() => setRabbitId(null)}><ArrowLeft size={14} aria-hidden />Back</Button>}
    <EmployeeRead key={JSON.stringify([cursor, rabbitId])} employees={employees} source={source} revision={revision} restoreFocus={lastSelected.current}
      cursor={cursor} rabbitId={rabbitId} onPage={setCursor} onSelect={id => { lastSelected.current = id; setRabbitId(id); }} onRetry={() => setRevision(value => value + 1)} />
  </section>;
}
