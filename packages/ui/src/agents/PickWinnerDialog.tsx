import { useState, type CSSProperties } from "react";
import type { Race } from "@matrix-os/contracts/agents-orchestration";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { AgentsClientError, type AgentsClient } from "./agents-client.js";
import { formatMetric, pickable } from "./race-metrics.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };
const HARNESS_LABEL: Record<string, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", pi: "Pi", agy: "Antigravity", hermes: "Hermes" };

/**
 * 5.3d Pick winner → keep one branch. Picking is disabled until a racer finished;
 * without tests on the chosen one the person confirms "No tests ran" (vacuous-truth
 * rule). The others' worktrees go after a 5 s undo; their branches stay 7 days.
 */
export function PickWinnerDialog({ open, onClose, client, race, onPicked }: {
  open: boolean;
  onClose(): void;
  client: AgentsClient;
  race: Race;
  onPicked(race: Race): void;
}) {
  const candidates = race.entries.filter(pickable);
  const [entryId, setEntryId] = useState<string | null>(null);
  const [confirmNoTests, setConfirmNoTests] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = candidates.find((entry) => entry.id === entryId) ?? null;
  const testsRan = chosen ? chosen.metrics.testsTotal !== null : false;

  async function pick() {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      onPicked(await client.races.pick(race.id, { entryId: chosen.id, baseRevision: race.revision, confirmNoTests }));
      onClose();
    } catch (failure: unknown) {
      setError(failure instanceof AgentsClientError && failure.code === "stale_revision" ? "The race changed: look again" : "Could not keep that branch · Retry");
    } finally {
      setBusy(false);
    }
  }

  return <StudioDialog open={open} onClose={onClose} title="Pick the winner"
    description="Keep one branch. The other worktrees are removed after 5 seconds (you can undo); their branches stay for 7 days."
    footer={<div className="flex w-full justify-end gap-2 text-xs">
      <button type="button" className="rounded-md px-2.5 py-1" onClick={onClose}>Cancel</button>
      <button type="button" data-testid="pick-confirm" disabled={!chosen || busy || (!testsRan && !confirmNoTests)} className="rounded-md px-2.5 py-1 font-medium disabled:opacity-50"
        style={{ background: "var(--text-primary, var(--foreground))", color: "var(--bg-surface, var(--background))" }} onClick={() => { void pick(); }}>Keep this branch</button>
    </div>}>
    {candidates.length === 0 ? <p className="text-xs" style={muted}>No racer has finished yet.</p> : <fieldset className="flex flex-col gap-1.5 text-xs" aria-label="Racers">
      {candidates.map((entry) => <label key={entry.id} className="flex items-center gap-2 rounded-md border p-2" style={border}>
        <input type="radio" name="winner" checked={entry.id === entryId} onChange={() => { setEntryId(entry.id); setConfirmNoTests(false); }} />
        <span className="font-medium">{HARNESS_LABEL[entry.harness] ?? entry.harness}</span>
        <span className="font-mono text-[11px]" style={muted}>{entry.branch}</span>
        <span className="ml-auto" style={muted}>tests {formatMetric("tests", entry.metrics)} · {formatMetric("diff", entry.metrics)}</span>
      </label>)}
    </fieldset>}
    {chosen && !testsRan ? <label className="mt-2 flex items-center gap-2 text-xs">
      <input type="checkbox" checked={confirmNoTests} onChange={(event) => setConfirmNoTests(event.target.checked)} />
      No tests ran on this branch; keep it anyway
    </label> : null}
    {error ? <p role="alert" className="mt-2 text-xs" style={{ color: "#B91C1C" }}>{error}</p> : null}
  </StudioDialog>;
}
