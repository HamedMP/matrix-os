import { useState } from "react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { Move, MoveOption } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { randomUUID } from "../random-uuid.js";
import { Pill } from "../studio/primitives/Pill.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

export interface MoveDialogProps {
  client: AgentsMissionClient;
  nodeId: string | null;
  onClose: () => void;
  onMoved: (moves: Move[]) => void;
}

/** Move to another harness (Figma 85.6, 85.7): targets with usage left, recommended first, exhausted dimmed. */
export function MoveDialog({ client, nodeId, onClose, onMoved }: MoveDialogProps) {
  const options = useSectionResource((signal) => (nodeId ? client.moves.options({ nodeId }, { signal }) : Promise.resolve([] as MoveOption[])), `move:${nodeId ?? "none"}`);
  const [picked, setPicked] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "moving" | "failed">("idle");
  const list = options.data ?? [];
  const keyOf = (option: MoveOption) => `${option.target.accountId}:${option.computerName}`;
  const choice = list.find((option) => keyOf(option) === picked) ?? list.find((option) => option.recommended && !option.disabledReason) ?? null;

  const move = () => {
    if (!nodeId || !choice) return;
    setState("moving");
    client.moves.start({ nodeIds: [nodeId], to: choice.target, clientRequestId: randomUUID() }).then(
      (moves) => { setState("idle"); onMoved(moves); },
      (cause: unknown) => {
        console.warn("[mission-control] move failed", cause instanceof Error ? cause.name : "UnknownError");
        setState("failed");
      },
    );
  };

  return (
    <StudioDialog open={nodeId !== null} onClose={onClose} title="Move to…" description="The conversation and worktree move; nothing is lost."
      footer={<>
        <Button tone="studio" variant="secondary" size="sm" onClick={onClose}>Cancel</Button>
        <Button tone="studio" size="sm" disabled={!choice || state === "moving"} onClick={move}>{state === "moving" ? "Moving…" : "Move"}</Button>
      </>}>
      {options.status === "loading" && !options.data ? <SectionLoading slow={options.slow} label="Loading targets" /> : (
        <ul className="sx-list" aria-label="Targets">
          {list.map((option) => (
            <li key={keyOf(option)}>
              <button type="button" className="sx-card sx-choice" style={{ width: "100%" }} disabled={option.disabledReason !== null}
                data-selected={choice !== null && keyOf(choice) === keyOf(option) ? "true" : undefined} data-dim={option.disabledReason ? "true" : undefined}
                aria-pressed={choice !== null && keyOf(choice) === keyOf(option)} onClick={() => setPicked(keyOf(option))}>
                <span className="sx-list-row">
                  <span className="sx-card-title">{option.label}</span>
                  <span className="sx-meta">{option.computerName}</span>
                  <span className="sx-spacer" />
                  {option.recommended ? <Pill tone="info">Recommended</Pill> : null}
                </span>
                <span className="sx-meta">{option.disabledReason ?? (option.usageLeftPct === null ? "usage unknown" : `${Math.round(option.usageLeftPct)}% left`)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {state === "failed" ? <p role="alert" className="sx-meta">Nothing moved. Try another target.</p> : null}
    </StudioDialog>
  );
}
