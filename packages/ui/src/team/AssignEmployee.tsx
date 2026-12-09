import { useState } from "react";
import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { Button } from "../Button.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import type { TeamEmployeeRecordComputer } from "./TeamEmployeePanel.js";

export function AssignEmployee({ source, onAssigned }: { source: TeamEmployeeRecordComputer; onAssigned(id: string): void }) {
  const [open, setOpen] = useState(false);
  return <><Button tone="studio" variant="outline" size="sm" onClick={() => setOpen(true)}>Assign an employee</Button>
    {open && <Assignment source={source} onClose={() => setOpen(false)} onAssigned={id => { setOpen(false); onAssigned(id); }} />}</>;
}

function Assignment({ source, onClose, onAssigned }: {
  source: TeamEmployeeRecordComputer; onClose(): void; onAssigned(id: string): void;
}) {
  const api = source.client.computer(source.slot).rabbits;
  const [cursor, setCursor] = useState<string | null>(null);
  const candidates = useSectionResource(signal => api.list({ employee: true, limit: 50, default: false, ...(cursor ? { cursor } : {}) }, { signal }), cursor ?? "");
  const personal = candidates.data?.rabbits.filter(r => !r.isMatrixRabbit && r.scope === "personal") ?? [];
  const [selected, setSelected] = useState<RabbitSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function assign() {
    if (!selected || busy) return;
    setBusy(true); setFailed(false);
    try {
      await api.employees.assign({ organizationId: source.organizationId, rabbitId: selected.rabbitId, baseRevision: selected.revision, confirmed: true });
      onAssigned(selected.rabbitId);
    } catch (error: unknown) {
      console.warn("[team] assignment failed", error instanceof Error ? error.name : "UnknownError");
      setFailed(true); setSelected(null); candidates.reload();
    } finally { setBusy(false); }
  }
  return <StudioDialog open title="Assign an employee" onClose={() => { if (!busy) onClose(); }}
    footer={<><Button tone="studio" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
      <Button tone="studio" disabled={!selected || busy} onClick={assign}>Confirm assignment</Button></>}>
    <p>Members of this organization will be able to see the employee profile, work identity and assigned computer.</p>
    {failed && <p role="alert">Couldn’t confirm the assignment. Select the employee again.</p>}
    {candidates.status === "loading" ? <SectionLoading slow={candidates.slow} label="Finding your employees" />
      : candidates.status === "error" ? <SectionError title="Employees unavailable" onRetry={candidates.reload} />
      : <>{personal.map(r =>
        <Button key={r.rabbitId} tone="studio" variant="outline" disabled={busy} aria-pressed={selected?.rabbitId === r.rabbitId}
          onClick={() => setSelected(r)}>{r.name} · {r.role}</Button>)}
        {!personal.length && <p>In Rabbits, give an employee a role and a work email or Slack handle, then return here.</p>}
        {candidates.data?.nextCursor && <Button tone="studio" variant="ghost" disabled={busy} onClick={() => { setSelected(null); setCursor(candidates.data!.nextCursor); }}>Next page</Button>}</>}
  </StudioDialog>;
}
