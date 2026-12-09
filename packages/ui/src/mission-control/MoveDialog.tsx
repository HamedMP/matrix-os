import { useState } from "react";
import { FileText, GitBranch, Info, MessageSquare, ShieldCheck, Users } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { Move, MoveOption, MoveOptionsResponse } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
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
  const choice = data.options.find((option) => keyOf(option) === picked && !option.disabledReason) ?? data.options.find((option) => option.recommended && !option.disabledReason) ?? null;
  const many = (nodeIds?.length ?? 0) > 1;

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
    <StudioDialog open={nodeIds !== null} onClose={onClose} title={many ? `Move ${nodeIds!.length} agents` : `Move ${data.agentLabel || first || ""}`}
      footer={<>
        <label className="mc-checkbox"><input type="checkbox" checked={handOff} onChange={(event) => setHandOff(event.target.checked)} />Auto-move at limit (Hand off)</label>
        <span className="sx-spacer" />
        <Button tone="studio" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button tone="studio" size="sm" disabled={!choice || state === "moving"} onClick={move}>
          {state === "moving" ? "Moving…" : choice ? `Move to ${harnessName(choice.target.harness)}` : "Move"}
        </Button>
      </>}>
      <div className="mc-dialog-wide sx-body">
        {options.status === "loading" && !options.data ? <SectionLoading slow={options.slow} label="Loading targets" /> : null}
        {!options.data && options.status === "error" ? <SectionError title="Targets unavailable" onRetry={options.reload} /> : null}
        {options.data ? (
          <>
            <div className="mc-now">
              <Mark harness={data.current.harness} />
              <span className="mc-stack"><span className="mc-title">Now: {data.current.label}</span><span className="sx-meta">{data.current.detail}</span></span>
              <span className="sx-spacer" />
              {data.current.level === "critical" || data.current.level === "out" ? <Pill tone="failed">{data.current.level === "out" ? "Out" : "Almost out"}</Pill> : null}
            </div>
            <span className="sx-meta">Move to</span>
            <div role="radiogroup" aria-label="Targets" className="sx-list">
              {data.options.map((option) => {
                const selected = choice !== null && keyOf(choice) === keyOf(option);
                return (
                  <button key={keyOf(option)} type="button" role="radio" className="mc-target" aria-checked={selected} disabled={option.disabledReason !== null} onClick={() => setPicked(keyOf(option))}>
                    <span className="mc-radio" aria-hidden />
                    <Mark harness={option.target.harness} />
                    <span className="mc-stack">
                      <span className="mc-title">{option.label}</span>
                      <span className="sx-meta">{option.disabledReason ?? option.detail}</span>
                    </span>
                    <span className="sx-spacer" />
                    {option.recommended ? <Pill tone="info">Recommended</Pill> : null}
                  </button>
                );
              })}
            </div>
            {data.carries.length > 0 ? (
              <>
                <span className="sx-meta">What moves</span>
                <ul className="sx-list">
                  {data.carries.map((carry) => {
                    const Icon = CARRY_ICON[carry.kind];
                    return <li key={carry.kind} className="mc-row"><Icon aria-hidden />{carry.text}</li>;
                  })}
                </ul>
              </>
            ) : null}
            <div className="mc-row mc-option" style={{ flexDirection: "row" }}>
              <Info aria-hidden size={14} />
              <span className="sx-meta">Old session stops last · resumable 7d.</span>
              <span className="sx-spacer" />
              <InfoTip label="Nothing moves halfway: if the new harness can't start, the old one resumes and nothing changes." />
            </div>
          </>
        ) : null}
        {state === "failed" ? <p role="alert" className="sx-meta">Nothing moved. Try another target.</p> : null}
      </div>
    </StudioDialog>
  );
}
