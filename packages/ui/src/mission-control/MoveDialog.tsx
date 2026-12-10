import { useState } from "react";
import { FileText, GitBranch, Info, MessageSquare, ShieldCheck, Users } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { Move, MoveOption, MoveOptionsResponse } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { Checkbox } from "../Checkbox.js";
import { randomUUID } from "../random-uuid.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Pill } from "../studio/primitives/Pill.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { harnessName } from "./board-model.js";

const CARRY_ICON = { worktree: GitBranch, brief: FileText, handoff: MessageSquare, children: Users, rules: ShieldCheck } as const;
const NONE: MoveOptionsResponse = { agentLabel: "", current: { harness: "", label: "", level: "ok", detail: "" }, options: [], carries: [] };

function keyOf(option: MoveOption): string {
  return `${option.target.accountId}:${option.computerName}`;
}

function Mark({ harness }: { harness: string }) {
  return isAgentMarkKind(harness) ? <AgentMark agent={harness} /> : null;
}

function NowCard({ current }: { current: MoveOptionsResponse["current"] }) {
  const out = current.level === "out";
  return (
    <div className="mc-now">
      <Mark harness={current.harness} />
      <span className="mc-stack"><span className="mc-title">Now: {current.label}</span><span className="sx-meta">{current.detail}</span></span>
      <span className="sx-spacer" />
      {out || current.level === "critical" ? <Pill tone="failed">{out ? "Out" : "Almost out"}</Pill> : null}
    </div>
  );
}

function TargetButton({ option, selected, onPick }: { option: MoveOption; selected: boolean; onPick: (key: string) => void }) {
  return (
    <button type="button" role="radio" className="mc-target" aria-checked={selected} disabled={option.disabledReason !== null} onClick={() => onPick(keyOf(option))}>
      <span className="mc-radio" aria-hidden />
      <Mark harness={option.target.harness} />
      <span className="mc-stack"><span className="mc-title">{option.label}</span><span className="sx-meta">{option.disabledReason ?? option.detail}</span></span>
      <span className="sx-spacer" />
      {option.recommended ? <Pill tone="info">Recommended</Pill> : null}
    </button>
  );
}

function MoveBody({ data, choiceKey, onPick }: { data: MoveOptionsResponse; choiceKey: string | null; onPick: (key: string) => void }) {
  return (
    <>
      <NowCard current={data.current} />
      <span className="sx-meta">Move to</span>
      <div role="radiogroup" aria-label="Targets" className="sx-list">
        {data.options.map((option) => <TargetButton key={keyOf(option)} option={option} selected={choiceKey === keyOf(option)} onPick={onPick} />)}
      </div>
      {data.carries.length > 0 ? <span className="sx-meta">What moves</span> : null}
      <ul className="sx-list">
        {data.carries.map((carry) => {
          const Icon = CARRY_ICON[carry.kind];
          return <li key={carry.kind} className="mc-row"><Icon aria-hidden />{carry.text}</li>;
        })}
      </ul>
      <div className="mc-row mc-option" style={{ flexDirection: "row" }}>
        <Info aria-hidden size={14} />
        <span className="sx-meta">Old session stops last · resumable 7d.</span>
        <span className="sx-spacer" />
        <InfoTip label="Nothing moves halfway: if the new harness can't start, the old one resumes and nothing changes." />
      </div>
    </>
  );
}

/** The picked target if it is movable, else the recommended one; exhausted targets are never chosen. */
function pickChoice(options: readonly MoveOption[], picked: string | null): MoveOption | null {
  const movable = options.filter((option) => !option.disabledReason);
  return movable.find((option) => keyOf(option) === picked) ?? movable.find((option) => option.recommended) ?? null;
}

function dialogTitle(nodeIds: string[] | null, agentLabel: string): string {
  if (nodeIds && nodeIds.length > 1) return `Move ${nodeIds.length} agents`;
  return `Move ${agentLabel || nodeIds?.[0] || ""}`;
}

function moveLabel(state: "idle" | "moving" | "failed", choice: MoveOption | null): string {
  if (state === "moving") return "Moving…";
  return choice ? `Move to ${harnessName(choice.target.harness)}` : "Move";
}

export interface MoveDialogProps {
  client: AgentsMissionClient;
  /** One agent, or up to 10 from the Fleet drawer; null closes the dialog. */
  nodeIds: string[] | null;
  onClose: () => void;
  onMoved: (moves: Move[]) => void;
}

/** Move to another harness (Figma 85.6): where it runs now, targets with usage, recommended first, and what moves. */
export function MoveDialog({ client, nodeIds, onClose, onMoved }: MoveDialogProps) {
  const first = nodeIds?.[0] ?? null;
  const options = useSectionResource((signal) => (first ? client.moves.options({ nodeId: first }, { signal }) : Promise.resolve(NONE)), `move:${nodeIds?.join(",") ?? "none"}`);
  const [picked, setPicked] = useState<string | null>(null);
  const [handOff, setHandOff] = useState(false);
  const [state, setState] = useState<"idle" | "moving" | "failed">("idle");
  const data = options.data ?? NONE;
  const choice = pickChoice(data.options, picked);

  const move = () => {
    if (!nodeIds || !choice) return;
    setState("moving");
    client.moves.start({ nodeIds, to: choice.target, setPoolPolicyHandOff: handOff, clientRequestId: randomUUID() }).then(
      (moves) => { setState("idle"); onMoved(moves); },
      (cause: unknown) => {
        console.warn("[mission-control] move failed", cause instanceof Error ? cause.name : "UnknownError");
        setState("failed");
      },
    );
  };

  return (
    <StudioDialog open={nodeIds !== null} onClose={onClose} title={dialogTitle(nodeIds, data.agentLabel)}
      footer={<>
        <label className="mc-checkbox"><Checkbox tone="studio" checked={handOff} onCheckedChange={(value) => setHandOff(value === true)} />Auto-move at limit (Hand off)</label>
        <span className="sx-spacer" />
        <Button tone="studio" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button tone="studio" size="sm" disabled={!choice || state === "moving" || options.status !== "ready"} onClick={move}>
          {moveLabel(state, choice)}
        </Button>
      </>}>
      <div className="mc-dialog-wide sx-body">
        {options.status === "loading" && !options.data ? <SectionLoading slow={options.slow} label="Loading targets" /> : null}
        {!options.data && options.status === "error" ? <SectionError title="Targets unavailable" onRetry={options.reload} /> : null}
        {options.data ? <MoveBody data={data} choiceKey={choice ? keyOf(choice) : null} onPick={setPicked} /> : null}
        {state === "failed" ? <p role="alert" className="sx-meta">Nothing moved. Try another target.</p> : null}
      </div>
    </StudioDialog>
  );
}
