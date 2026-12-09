import { useMemo, useRef, useState } from "react";
import { Minus, Plus, X } from "lucide-react";
import type { FleetComputer } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { randomUUID } from "../random-uuid.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import type { AgentMarkKind } from "../studio/primitives/primitive-model.js";
import { Menu } from "../studio/shell/Menu.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { computerLoadLine } from "./board-model.js";

export type NeedsYouRouting = "inbox" | "inbox_phone" | "parent";

/** The Board's create-goal request (WS-4 `goals.create`, Figma 93.8). */
export interface NewGoalInput {
  programId: string;
  title: string;
  clientRequestId: string;
  computerIds: string[];
  agentMix: Array<{ harness: string; count: number }>;
  needsYouRouting: NeedsYouRouting;
  stopAt: { budgetMinor: number | null; maxHours: number | null };
  specPath?: string;
  specComputerId?: string;
}

/** Harnesses a goal can mix; `agy` is Antigravity's harness id. */
const HARNESSES: Array<{ id: string; mark: AgentMarkKind; label: string }> = [
  { id: "claude", mark: "claude", label: "Claude" },
  { id: "codex", mark: "codex", label: "Codex" },
  { id: "opencode", mark: "opencode", label: "OpenCode" },
  { id: "pi", mark: "pi", label: "Pi" },
  { id: "agy", mark: "antigravity", label: "Antigravity" },
  { id: "hermes", mark: "hermes", label: "Hermes" },
];
const PER_HARNESS_MAX = 8;
const TOTAL_MAX = 16;
const COMPUTERS_MAX = 16;

const ROUTING: Array<{ id: NeedsYouRouting; label: string }> = [
  { id: "inbox_phone", label: "Inbox + phone" },
  { id: "inbox", label: "Inbox only" },
  { id: "parent", label: "The parent agent" },
];
const STOP_AT = [
  { id: "10-1", label: "$10 · or 1 h", budgetMinor: 1000, maxHours: 1 },
  { id: "25-4", label: "$25 · or 4 h", budgetMinor: 2500, maxHours: 4 },
  { id: "50-8", label: "$50 · or 8 h", budgetMinor: 5000, maxHours: 8 },
  { id: "none", label: "No limit", budgetMinor: null, maxHours: null },
] as const;

/** Online computers first, then the most headroom (lowest CPU), so the defaults land where there is room. */
function byHeadroom(computers: readonly FleetComputer[]): FleetComputer[] {
  const rank = { ok: 0, busy: 1, saturated: 2, offline: 3 } as const;
  return [...computers].sort((a, b) => rank[a.state] - rank[b.state] || (a.cpuPct ?? 100) - (b.cpuPct ?? 100));
}

export interface NewGoalDialogProps {
  open: boolean;
  programId: string;
  computers: readonly FleetComputer[];
  onClose: () => void;
  onCreate: (input: NewGoalInput) => Promise<unknown>;
  onCreated: () => void;
}

/** Agents › Board · New goal (Figma 93.8): goal, page, computers, agent mix, Needs you routing and a stop limit. */
export function NewGoalDialog(props: NewGoalDialogProps) {
  // Remount per open, so each intent gets one clientRequestId and a clean form.
  return props.open ? <NewGoalForm {...props} /> : null;
}

function NewGoalForm({ programId, computers, onClose, onCreate, onCreated }: NewGoalDialogProps) {
  const ordered = useMemo(() => byHeadroom(computers), [computers]);
  // One clientRequestId per intent: an unchanged retry reuses it; an edited form is a new intent (WS-4 contract).
  const attempt = useRef<{ id: string; key: string } | null>(null);
  const [title, setTitle] = useState("");
  const [specPath, setSpecPath] = useState("");
  const [specComputerId, setSpecComputerId] = useState<string>(() => ordered[0]?.computerId ?? "");
  const [computerIds, setComputerIds] = useState<string[]>(() => ordered.filter((c) => c.state !== "offline").slice(0, 1).map((c) => c.computerId));
  const [mix, setMix] = useState<Array<{ harness: string; count: number }>>([{ harness: "claude", count: 1 }]);
  const [routing, setRouting] = useState<NeedsYouRouting>("inbox_phone");
  const [stopId, setStopId] = useState<(typeof STOP_AT)[number]["id"]>("25-4");
  const [state, setState] = useState<"idle" | "saving" | "failed" | "saved">("idle");

  const total = mix.reduce((sum, entry) => sum + entry.count, 0);
  const spec = specPath.trim();
  const valid = title.trim().length > 0 && computerIds.length > 0 && total > 0 && (!spec || specComputerId !== "");
  const toggleComputer = (id: string) => setComputerIds((current) => current.includes(id) ? current.filter((entry) => entry !== id) : current.length >= COMPUTERS_MAX ? current : [...current, id]);
  const setCount = (harness: string, count: number) => setMix((current) => current.map((entry) => entry.harness === harness ? { ...entry, count } : entry).filter((entry) => entry.count > 0));
  const unused = HARNESSES.filter((h) => !mix.some((entry) => entry.harness === h.id));

  const start = () => {
    if (!valid || state === "saving") return;
    const stop = STOP_AT.find((entry) => entry.id === stopId)!;
    const plan = {
      programId, title: title.trim().slice(0, 80), computerIds, agentMix: mix, needsYouRouting: routing,
      stopAt: { budgetMinor: stop.budgetMinor, maxHours: stop.maxHours }, ...(spec ? { specPath: spec.slice(0, 512), specComputerId } : {}),
    };
    const key = JSON.stringify(plan);
    if (attempt.current?.key !== key) attempt.current = { id: randomUUID(), key };
    setState("saving");
    onCreate({ ...plan, clientRequestId: attempt.current.id }).then(
      () => { setState("saved"); onCreated(); },
      (cause: unknown) => { console.warn("[mission-control] create goal failed", cause instanceof Error ? cause.name : "UnknownError"); setState("failed"); },
    );
  };

  if (state === "saved") {
    return (
      <StudioDialog open onClose={onClose} title="Goal added" description="It's on the Board. Agents start when a dispatcher picks it up; nothing is running yet."
        footer={<Button tone="studio" size="md" onClick={onClose}>Done</Button>}>
        {null}
      </StudioDialog>
    );
  }

  return (
    <StudioDialog open onClose={onClose} title="New goal" description="Agents plan, split and report back here."
      footer={<>
        <Button tone="studio" variant="outline" size="md" onClick={onClose}>Cancel</Button>
        <Button tone="studio" size="md" disabled={!valid || state === "saving"} onClick={start}>{state === "saving" ? "Starting…" : "Start goal"}</Button>
      </>}>
      <div className="mc-goal-form">
        <label className="mc-field"><span className="mc-field-label">Goal</span>
          <Input tone="studio" value={title} maxLength={80} placeholder="Ship Notion-like pages (Phase 2)" aria-label="Goal" onChange={(event) => setTitle(event.target.value)} />
        </label>
        <div className="mc-field"><span className="mc-field-label">From a page</span>
          <div className="mc-spec-link">
            <input className="mc-spec-input" value={specPath} maxLength={512} placeholder="specs/…/spec.md (optional)" aria-label="Page path" onChange={(event) => setSpecPath(event.target.value)} />
            {spec ? (
              <>
                <Select value={specComputerId} onValueChange={setSpecComputerId}>
                  <SelectTrigger tone="studio" aria-label="Page computer"><SelectValue placeholder="Computer" /></SelectTrigger>
                  <SelectContent>{ordered.map((c) => <SelectItem key={c.computerId} value={c.computerId}>{c.name}</SelectItem>)}</SelectContent>
                </Select>
                <Button tone="studio" variant="ghost" size="icon" aria-label="Clear page" onClick={() => setSpecPath("")}><X aria-hidden size={14} /></Button>
              </>
            ) : null}
          </div>
        </div>
        <div className="mc-field"><span className="mc-field-label">Run on <InfoTip label="Agents are placed on the picked computers with the most room first." /></span>
          {ordered.length === 0 ? <span className="sx-meta">No computers connected</span> : (
            <div className="mc-choice-row" role="group" aria-label="Run on">
              {ordered.map((computer) => (
                <button key={computer.computerId} type="button" className="mc-choice" aria-pressed={computerIds.includes(computer.computerId)}
                  disabled={computer.state === "offline"} onClick={() => toggleComputer(computer.computerId)}>
                  <span className="mc-choice-name">{computer.name}</span><span className="sx-meta">{computerLoadLine(computer)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="mc-field"><span className="mc-field-label">Agents</span>
          <div className="mc-choice-row" role="group" aria-label="Agents">
            {mix.map((entry) => {
              const harness = HARNESSES.find((h) => h.id === entry.harness)!;
              return (
                <span key={entry.harness} className="mc-choice mc-mix">
                  <AgentMark agent={harness.mark} />
                  <span>{harness.label} × {entry.count}</span>
                  <button type="button" className="mc-mix-step" aria-label={`One less ${harness.label}`} onClick={() => setCount(entry.harness, entry.count - 1)}><Minus aria-hidden size={12} /></button>
                  <button type="button" className="mc-mix-step" aria-label={`One more ${harness.label}`} disabled={entry.count >= PER_HARNESS_MAX || total >= TOTAL_MAX}
                    onClick={() => setCount(entry.harness, entry.count + 1)}><Plus aria-hidden size={12} /></button>
                </span>
              );
            })}
            {unused.length > 0 && total < TOTAL_MAX ? (
              <Menu label="Add an agent" trigger={<Button tone="studio" variant="ghost" size="icon" aria-label="Add an agent"><Plus aria-hidden size={14} /></Button>}
                sections={[{ id: "harness", items: unused.map((h) => ({ id: h.id, label: h.label, onSelect: () => setMix((current) => [...current, { harness: h.id, count: 1 }]) })) }]} />
            ) : null}
          </div>
        </div>
        <div className="mc-field-pair">
          <div className="mc-field"><span className="mc-field-label">Needs you goes to</span>
            <Select value={routing} onValueChange={(value) => setRouting(value as NeedsYouRouting)}>
              <SelectTrigger tone="studio" aria-label="Needs you goes to"><SelectValue /></SelectTrigger>
              <SelectContent>{ROUTING.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="mc-field"><span className="mc-field-label">Stop at</span>
            <Select value={stopId} onValueChange={(value) => setStopId(value as typeof stopId)}>
              <SelectTrigger tone="studio" aria-label="Stop at"><SelectValue /></SelectTrigger>
              <SelectContent>{STOP_AT.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        {state === "failed" ? <p role="alert" className="sx-meta">Couldn't add the goal. Try again.</p> : null}
      </div>
    </StudioDialog>
  );
}
