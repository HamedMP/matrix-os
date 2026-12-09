import { useState } from "react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { GoalDetail } from "@matrix-os/contracts/agents-mission";
import { Input } from "../Input.js";
import { Button } from "../Button.js";
import { money } from "./board-model.js";
import { useMissionAction } from "./use-mission-action.js";

export function GoalPlan({ detail, client, reload }: { detail: GoalDetail; client: AgentsMissionClient; reload: () => void }) {
  const [tokens, setTokens] = useState("");
  const action = useMissionAction();
  const plan = detail.plan;
  if (!plan) return null;
  const control = client.conductor;
  const state = detail.orchestration?.state ?? "awaiting_approval";
  const allPaused = detail.orchestration?.allPaused === true;
  const costMinor = plan.stopAt.budgetMinor ?? 0;
  const tokenCap = Number(tokens);
  const valid = /^\d{1,10}$/.test(tokens) && tokenCap <= 1_000_000_000;
  return (
    <section aria-label="Orchestration plan">
      <div className="mc-block-head"><span>Plan</span><span>{detail.goal.layersPlanned} layers</span></div>
      <ul className="sx-list">{plan.agentMix.map(entry => <li key={entry.harness}>{entry.count} × {entry.harness}</li>)}</ul>
      <p className="sx-meta">{plan.computerIds.join(", ")} · {money(costMinor)} spend limit{plan.stopAt.maxHours ? ` · ${plan.stopAt.maxHours} hours` : ""}</p>
      {state === "approved" && <p role="status">Plan approved</p>}
      {state === "expired" && <p role="status">Plan time limit reached</p>}
      {(allPaused || state === "paused") && <p role="status">{allPaused ? "All goals paused" : "Goal paused"}</p>}
      {control && <>
        {!allPaused && (state === "awaiting_approval" || state === "paused") && <>
          <label>Token limit<Input tone="studio" type="number" min={0} max={1_000_000_000} value={tokens} onChange={event => setTokens(event.target.value)} /></label>
          <Button tone="studio" size="sm" disabled={action.busy !== null || !valid}
            onClick={() => action.run("approve", () => control.approve({ goalId: detail.goal.id, revision: detail.goal.revision, tokenCap, costMinor }), "Couldn't approve this plan. Refresh and review it again.", reload)}>Approve plan</Button>
        </>}
        <Button tone="studio" size="sm" variant="outline" disabled={action.busy !== null}
          onClick={() => action.run("pause", () => control.pauseAll({ paused: !allPaused }), "Couldn't change the pause setting.", reload)}>
          {allPaused ? "Allow goal approvals" : "Pause all goals"}
        </Button>
        {action.error && <p role="alert">{action.error}</p>}
      </>}
    </section>
  );
}
