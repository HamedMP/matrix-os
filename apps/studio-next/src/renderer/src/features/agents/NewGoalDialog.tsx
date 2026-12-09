import type { GoalSummary } from "@matrix-os/contracts/agents-mission";
import { useEffect, useRef, useState } from "react";
import { AgentMark, Button, Checkbox, Dialog, Field, Input, Select } from "@matrix-os/studio-ui";
import type { MixHarness } from "./board-model";
import { createGoal, goalCreateMessage, planIdOf, type FleetTile, type GoalCreateInput } from "./board-data";

const HARNESSES: ReadonlyArray<{ id: MixHarness; label: string }> = [
  { id: "claude", label: "Claude" }, { id: "codex", label: "Codex" }, { id: "opencode", label: "OpenCode" }, { id: "pi", label: "Pi" },
];
const COUNTS = ["0", "1", "2", "3", "4", "5", "6", "8"] as const;
type Count = (typeof COUNTS)[number];
const HOURS = ["none", "1", "2", "4", "8"] as const;
type Hours = (typeof HOURS)[number];
type Routing = GoalCreateInput["needsYouRouting"];

/** Checks the form the way the gateway does, so errors show before the call. Exported for tests. */
export function goalFormError(input: { title: string; computerIds: readonly string[]; total: number; budget: string; specPath: string }): string | null {
  if (!input.title.trim()) return "Name the goal.";
  if (!input.computerIds.length) return "Pick at least one computer.";
  if (input.total < 1) return "Add at least one agent.";
  if (input.total > 16) return "At most 16 agents per goal.";
  if (input.budget.trim() && !/^\d{1,2}$/.test(input.budget.trim())) return "Budget is whole dollars, up to $50.";
  if (input.budget.trim() && Number(input.budget) > 50) return "Budget is whole dollars, up to $50.";
  if (input.specPath.trim() && input.specPath.split("/").some((part) => !part || part === "." || part === "..")) return "Spec path is relative, like specs/2787/spec.md.";
  return null;
}

/**
 * New goal (Agents › Board; no Figma frame yet, built from 85.1/85.19 parts): what to deliver, where it runs,
 * which agents, where questions go and when to stop. Creates the goal; the drawer then shows the plan to approve.
 */
export function NewGoalDialog({ open, programId, fleet, onClose, onCreated }: {
  open: boolean; programId: string | null; fleet: readonly FleetTile[]; onClose(): void; onCreated(goal: GoalSummary): void;
}) {
  const [title, setTitle] = useState("");
  const [specPath, setSpecPath] = useState("");
  const [repo, setRepo] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [mix, setMix] = useState<Record<MixHarness, Count>>({ claude: "2", codex: "1", opencode: "0", pi: "0", agy: "0", hermes: "0" });
  const [routing, setRouting] = useState<Routing>("inbox_phone");
  const [budget, setBudget] = useState("25");
  const [hours, setHours] = useState<Hours>("4");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef(crypto.randomUUID());
  const reachable = fleet.filter((tile) => tile.computerId && tile.state !== "offline");

  useEffect(() => {
    if (!open) return;
    requestId.current = crypto.randomUUID();
    setError(null);
    setChosen(reachable.slice(0, 1).map((tile) => planIdOf(tile, fleet)!));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset once per open.
  }, [open]);

  const agentMix = HARNESSES.map((h) => ({ harness: h.id, count: Number(mix[h.id]) })).filter((entry) => entry.count > 0);
  const total = agentMix.reduce((sum, entry) => sum + entry.count, 0);

  const create = async () => {
    const invalid = goalFormError({ title, computerIds: chosen, total, budget, specPath });
    if (invalid) { setError(invalid); return; }
    setBusy(true);
    setError(null);
    try {
      const goal = await createGoal({
        title: title.trim().slice(0, 80),
        ...(programId ? { programId } : {}),
        ...(specPath.trim() ? { specPath: specPath.trim(), specComputerId: chosen[0]! } : {}),
        ...(repo.trim() ? { repo: repo.trim() } : {}),
        computerIds: chosen,
        agentMix,
        needsYouRouting: routing,
        stopAt: { budgetMinor: budget.trim() ? Number(budget) * 100 : null, maxHours: hours === "none" ? null : Number(hours) },
      }, requestId.current);
      setTitle(""); setSpecPath(""); setRepo("");
      onCreated(goal);
    } catch (failure: unknown) {
      console.warn("[agents] goal create failed", failure instanceof Error ? failure.name : "UnknownError");
      setError(goalCreateMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="New goal" width={560}
      footer={<>
        <span className="type-small min-w-0 flex-1 text-text-faint">{total} {total === 1 ? "agent" : "agents"} · you approve the plan next</span>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={() => void create()}>{busy ? "Creating…" : "Create goal"}</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <Field label="Goal">{(id) => <Input id={id} value={title} maxLength={80} placeholder="WS-9 Desktop, files, browser" onChange={(event) => setTitle(event.target.value)} />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Spec (optional)">{(id) => <Input id={id} value={specPath} maxLength={512} placeholder="specs/2787/spec.md" onChange={(event) => setSpecPath(event.target.value)} />}</Field>
          <Field label="GitHub repo (optional)">{(id) => <Input id={id} value={repo} maxLength={140} placeholder="owner/repo" onChange={(event) => setRepo(event.target.value)} />}</Field>
        </div>
        <Field label="Run on">
          {() => (
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {fleet.map((tile) => {
                const id = planIdOf(tile, fleet);
                return (
                <Checkbox key={tile.slot} label={tile.name} disabled={!id || tile.state === "offline"}
                  checked={Boolean(id && chosen.includes(id))}
                  onChange={(on) => id && setChosen((current) => (on ? [...new Set([...current, id])] : current.filter((other) => other !== id)))}>
                  <span className="type-body text-text-primary">{tile.name}</span>
                  <span className="type-caption ml-1.5 text-text-faint">{tile.line}</span>
                </Checkbox>
                );
              })}
            </div>
          )}
        </Field>
        <Field label="Agents">
          {() => (
            <div className="grid grid-cols-2 gap-x-6 gap-y-2">
              {HARNESSES.map((h) => (
                <span key={h.id} className="flex items-center gap-1.5">
                  <AgentMark agent={h.id} />
                  <span className="type-small min-w-0 flex-1 truncate text-text-primary">{h.label}</span>
                  <Select label={`${h.label} agents`} value={mix[h.id]} width={56} onChange={(value) => setMix((current) => ({ ...current, [h.id]: value }))} options={COUNTS.map((n) => ({ value: n, label: n }))} />
                </span>
              ))}
            </div>
          )}
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Questions go to">{() => <Select<Routing> label="Questions go to" value={routing} onChange={setRouting} className="w-full"
            options={[{ value: "inbox_phone", label: "Activity + phone" }, { value: "inbox", label: "Activity" }, { value: "parent", label: "Parent agent" }]} />}</Field>
          <Field label="Budget ($)">{(id) => <Input id={id} value={budget} inputMode="numeric" maxLength={2} placeholder="None" onChange={(event) => setBudget(event.target.value)} />}</Field>
          <Field label="Stop after">{() => <Select<Hours> label="Stop after" value={hours} onChange={setHours} className="w-full" options={HOURS.map((h) => ({ value: h, label: h === "none" ? "No limit" : `${h} h` }))} />}</Field>
        </div>
        {error ? <p role="alert" className="type-small m-0 text-tint-text-failed">{error}</p> : null}
      </div>
    </Dialog>
  );
}
