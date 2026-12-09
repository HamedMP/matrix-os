import { useState } from "react";
import { IDEA_LIMITS, IdeaInputSchema, type IdeaInput } from "@matrix-os/contracts/discovery";
import { DiscoverDialog as Dialog } from "../primitives/DiscoverDialog.js";
import { DialogFooter } from "../../DialogFooter.js";
import { DialogTitle } from "../../DialogTitle.js";

const num = (value: string): number | null => (value.trim() === "" || !Number.isFinite(Number(value)) ? null : Math.max(0, Number(value)));

/** "Add one" (R25) and editing an idea's return, risks and assumption (R26). */
export function IdeaForm({ initial, teams, busy, onCancel, onSave }: { initial: IdeaInput | null; teams: readonly string[]; busy: boolean; onCancel: () => void; onSave: (input: IdeaInput) => void }) {
  const [input, setInput] = useState<IdeaInput>(initial ?? { title: "", problem: "", teams: [], impact: 2, effort: 2, hoursPerWeek: null, valuePerYear: null, setupCost: null, risks: [], assumption: "", findingIds: [] });
  const [risk, setRisk] = useState("");
  const set = (patch: Partial<IdeaInput>) => setInput((i) => ({ ...i, ...patch }));
  const chosenTeams = new Set(input.teams);
  const valid = IdeaInputSchema.safeParse(input).success;
  return (
    <Dialog open onClose={onCancel} aria-label={initial ? "Edit idea" : "Add an idea"} className="mdisc-dialog">
      <form onSubmit={(e) => { e.preventDefault(); if (valid) onSave(input); }}>
        <DialogTitle>{initial ? "Edit idea" : "Add an idea"}</DialogTitle>
        <label className="mdisc-field"><span>Title</span><input value={input.title} maxLength={IDEA_LIMITS.titleMax} placeholder="Supplier invoice coding" onChange={(e) => set({ title: e.target.value })} /></label>
        <label className="mdisc-field"><span>Problem</span><textarea rows={2} value={input.problem} maxLength={IDEA_LIMITS.problemMax} onChange={(e) => set({ problem: e.target.value })} /></label>
        <div className="mdisc-chips" role="group" aria-label="Teams">
          {teams.map((team) => <button key={team} type="button" className="mdisc-chip-toggle" aria-pressed={chosenTeams.has(team)} onClick={() => set({ teams: chosenTeams.has(team) ? input.teams.filter((t) => t !== team) : [...input.teams, team] })}>{team}</button>)}
        </div>
        <div className="mdisc-two">
          <label className="mdisc-field"><span>Impact</span><select value={input.impact} onChange={(e) => set({ impact: Number(e.target.value) })}><option value={3}>High</option><option value={2}>Medium</option><option value={1}>Low</option></select></label>
          <label className="mdisc-field"><span>Effort</span><select value={input.effort} onChange={(e) => set({ effort: Number(e.target.value) })}><option value={1}>Low</option><option value={2}>Medium</option><option value={3}>High</option></select></label>
        </div>
        <div className="mdisc-two">
          <label className="mdisc-field"><span>Hours saved per week</span><input inputMode="decimal" value={input.hoursPerWeek ?? ""} onChange={(e) => set({ hoursPerWeek: num(e.target.value) })} /></label>
          <label className="mdisc-field"><span>Value per year</span><input inputMode="decimal" value={input.valuePerYear ?? ""} onChange={(e) => set({ valuePerYear: num(e.target.value) })} /></label>
        </div>
        <label className="mdisc-field"><span>Setup cost</span><input inputMode="decimal" value={input.setupCost ?? ""} onChange={(e) => set({ setupCost: num(e.target.value) })} /></label>
        <div className="mdisc-field">
          <span>Risks</span>
          <ul className="mdisc-list">{input.risks.map((r) => <li key={r.risk} className="mdisc-list-row"><span className="mdisc-grow">{r.risk}</span><button type="button" className="mdisc-link" onClick={() => set({ risks: input.risks.filter((x) => x.risk !== r.risk) })}>Remove</button></li>)}</ul>
          {input.risks.length < IDEA_LIMITS.risksMax ? (
            <span className="mdisc-inline-add">
              <input aria-label="New risk" value={risk} maxLength={300} placeholder="Wrong cost centre" onChange={(e) => setRisk(e.target.value)} />
              <button type="button" className="mdisc-button" disabled={!risk.trim() || input.risks.some((r) => r.risk === risk.trim())} onClick={() => { set({ risks: [...input.risks, { risk: risk.trim(), mitigation: "" }] }); setRisk(""); }}>Add risk</button>
            </span>
          ) : null}
        </div>
        <label className="mdisc-field"><span>Assumption to test first</span><input value={input.assumption} maxLength={300} onChange={(e) => set({ assumption: e.target.value })} /></label>
        <DialogFooter>
          <button type="button" className="mdisc-button" onClick={onCancel}>Cancel</button>
          <button type="submit" className="mdisc-button mdisc-button-dark" disabled={busy || !valid}>{initial ? "Save" : "Add idea"}</button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
