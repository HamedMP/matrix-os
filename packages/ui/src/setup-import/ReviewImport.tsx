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

interface GroupProps {
  group: PreviewGroup;
  run: ImportRun;
  choices: Record<string, ConflictChoice>;
  onChoose: (itemId: string) => void;
  vault: boolean;
  onVault: (value: boolean) => void;
}

const strippedIn = (group: PreviewGroup) => group.items.reduce((sum, item) => sum + item.secretsStripped, 0);

/** The pill and info tip next to each group title. */
function GroupBadge({ group }: { group: PreviewGroup }) {
  const stripped = strippedIn(group);
  const conflicts = group.items.filter((item) => item.conflict).length;
  if (group.id === "live") return <><Pill tone="done">Attach in place</Pill><InfoTip label="Running panes keep running. Matrix attaches to them as your user; nothing is restarted or killed." /></>;
  if (group.id === "mcp") return stripped > 0 ? <><Pill tone="needs-you">{stripped} secrets stripped</Pill><InfoTip label="Never leaves in clear." /></> : null;
  if (group.id === "skills") return conflicts > 0 ? <Pill tone="info">{conflicts} {conflicts === 1 ? "conflict" : "conflicts"}</Pill> : null;
  return <><Pill tone="done">Main computer · never R2</Pill><InfoTip label="History streams to ~/history/ on your Main computer. It never goes to cloud storage." /></>;
}

function SkillsLine({ group, choices, onChoose }: Pick<GroupProps, "group" | "choices" | "onChoose">) {
  const choiceOf = (itemId: string) => CHOICE_LABEL[choices[itemId] ?? "keep_both"];
  return (
    <p className="cx-meta">
      {group.items.filter((item) => !item.conflict).map((item) => item.summary).join(" · ")}
      {group.items.filter((item) => item.conflict).map((item) => (
        <span key={item.id}> · {item.label} (<button type="button" className="cx-details" aria-label={`Conflict for ${item.label}: ${choiceOf(item.id)}`} onClick={() => onChoose(item.id)}>{choiceOf(item.id)}</button>)</span>
      ))}
      .
    </p>
  );
}

/** One short line per group (87.6). */
function GroupBody({ group, run, choices, onChoose, vault, onVault }: GroupProps) {
  if (group.id === "live") return <p className="cx-meta">{group.items.map((item) => item.summary).join(" + ")} attach live.</p>;
  if (group.id === "skills") return <SkillsLine group={group} choices={choices} onChoose={onChoose} />;
  if (group.id === "history") return <p className="cx-meta">{formatSize(run.historyBytes)} → ~/history/ on Main. {run.recentDays} d as chats.</p>;
  return (
    <div className="setup-import-secret-copy">
      <p className="cx-meta">Secrets stay local.</p>
      {run.keychainKeys > 0 ? <label className="cx-check cx-meta"><input type="checkbox" checked={vault} onChange={(event) => onVault(event.target.checked)} />Move {run.keychainKeys} keys via Keychain → Vault.</label> : null}
    </div>
  );
}

function GroupCard(props: GroupProps) {
  const { group } = props;
  return (
    <section className="cx-card" data-tone={group.id === "mcp" && strippedIn(group) > 0 ? "warn" : undefined} aria-label={group.title} data-testid={`review-${group.id}`}>
      <div className="cx-card-head">
        <h2 className="cx-card-title">{group.title} ({group.count.toLocaleString("en-US")})</h2>
        <GroupBadge group={group} />
      </div>
      <GroupBody {...props} />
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
      <div className="cx-grid-2 setup-import-preview" data-testid="import-preview">
        {previewGroups(run.items).map((group) => <GroupCard key={group.id} group={group} run={run} choices={choices} onChoose={choose} vault={vault} onVault={setVault} />)}
      </div>
      <div className="cx-card setup-import-rules" data-tone="muted">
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
