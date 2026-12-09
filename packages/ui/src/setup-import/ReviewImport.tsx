import { useState } from "react";
import type { ConflictChoice, ImportRun } from "@matrix-os/contracts/setup-import";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { DetailsToggle } from "../compute-onboarding/PageHero.js";
import { CHOICE_LABEL, formatSize, nextChoice, previewGroups, type PreviewGroup } from "./setup-import-model.js";

function downloadPlan(run: ImportRun, choices: Record<string, ConflictChoice>) {
  const plan = { runId: run.id, computerId: run.computerId, sources: run.sources, choices, items: run.items.map(({ id, kind, label, count, rejected }) => ({ id, kind, label, count, rejected })) };
  const url = URL.createObjectURL(new Blob([JSON.stringify(plan, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `matrix-import-plan-${run.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function GroupCard({ group, run, choices, onChoose, vault, onVault }: {
  group: PreviewGroup;
  run: ImportRun;
  choices: Record<string, ConflictChoice>;
  onChoose: (itemId: string) => void;
  vault: boolean;
  onVault: (value: boolean) => void;
}) {
  const stripped = group.items.reduce((sum, item) => sum + item.secretsStripped, 0);
  const conflicts = group.items.filter((item) => item.conflict);
  return (
    <section className="cx-card" data-tone={group.id === "mcp" && stripped > 0 ? "warn" : undefined} aria-label={group.title} data-testid={`review-${group.id}`}>
      <div className="cx-card-head">
        <h2 className="cx-card-title">{group.title} ({group.count.toLocaleString("en-US")})</h2>
        {group.id === "live" ? <><Pill tone="done">Attach in place</Pill><InfoTip label="Running panes keep running. Matrix attaches to them as your user; nothing is restarted or killed." /></> : null}
        {group.id === "mcp" && stripped > 0 ? <><Pill tone="needs-you">{stripped} secrets stripped</Pill><InfoTip label="Never leaves in clear." /></> : null}
        {group.id === "skills" && conflicts.length > 0 ? <Pill tone="info">{conflicts.length} {conflicts.length === 1 ? "conflict" : "conflicts"}</Pill> : null}
        {group.id === "history" ? <><Pill tone="done">Main computer · never R2</Pill><InfoTip label="History streams to ~/history/ on your Main computer. It never goes to cloud storage." /></> : null}
      </div>
      {group.id === "live" ? <p className="cx-meta">{group.items.map((item) => item.summary).join(" + ")} attach live.</p> : null}
      {group.id === "mcp" ? (
        <>
          <p className="cx-meta">Secrets stay local.</p>
          {run.keychainKeys > 0 ? <label className="cx-check cx-meta"><input type="checkbox" checked={vault} onChange={(event) => onVault(event.target.checked)} />Move {run.keychainKeys} keys via Keychain → Vault.</label> : null}
        </>
      ) : null}
      {group.id === "skills" ? (
        <p className="cx-meta">
          {group.items.filter((item) => !item.conflict).map((item) => item.summary).join(" · ")}
          {conflicts.map((item) => (
            <span key={item.id}> · {item.label} (<button type="button" className="cx-details" aria-label={`Conflict for ${item.label}: ${CHOICE_LABEL[choices[item.id] ?? "keep_both"]}`} onClick={() => onChoose(item.id)}>{CHOICE_LABEL[choices[item.id] ?? "keep_both"]}</button>)</span>
          ))}
          .
        </p>
      ) : null}
      {group.id === "history" ? <p className="cx-meta">{formatSize(run.historyBytes)} → ~/history/ on Main. {run.recentDays} d as chats.</p> : null}
    </section>
  );
}

/** Figma 87.6 / 87.11: what comes over, conflicts, stripped secrets and the opt-in Vault hand-off. */
export function ReviewImport({ run, busy, onBack, onApply }: {
  run: ImportRun;
  busy: boolean;
  onBack: () => void;
  onApply: (choices: Record<string, ConflictChoice>, vaultHandoff: boolean) => void;
}) {
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({});
  // Opt-in only: off until the owner ticks it.
  const [vault, setVault] = useState(false);
  const [details, setDetails] = useState(false);
  const rejected = run.items.filter((item) => item.rejected);
  const choose = (itemId: string) => setChoices((prev) => ({ ...prev, [itemId]: nextChoice(prev[itemId] ?? "keep_both") }));
  return (
    <>
      <div className="cx-grid-2" data-testid="import-preview">
        {previewGroups(run.items).map((group) => <GroupCard key={group.id} group={group} run={run} choices={choices} onChoose={choose} vault={vault} onVault={setVault} />)}
      </div>
      <div className="cx-card" data-tone="muted">
        <div className="cx-card-head"><span className="cx-meta">Unsafe rules blocked automatically.</span><span className="cx-spacer" /><DetailsToggle open={details} onToggle={() => setDetails((value) => !value)} /></div>
        {details ? (
          <ul className="cx-checklist">
            {rejected.length === 0 ? <li>No unsafe rules found.</li> : rejected.map((item) => <li key={item.id}>{item.label}: {item.rejected}</li>)}
          </ul>
        ) : null}
      </div>
      <div className="cx-actions">
        <Button tone="studio" variant="secondary" size="sm" onClick={onBack}>Back</Button>
        <span className="cx-spacer" />
        <Button tone="studio" variant="secondary" size="sm" onClick={() => downloadPlan(run, choices)}>Export plan</Button>
        <Button tone="studio" size="sm" disabled={busy} onClick={() => onApply(choices, vault)}>Import</Button>
      </div>
    </>
  );
}
