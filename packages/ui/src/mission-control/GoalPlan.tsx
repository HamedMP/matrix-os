import { useState } from "react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { GoalDetail } from "@matrix-os/contracts/agents-mission";
import { Input } from "../Input.js";
import { Button } from "../Button.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { harnessName, money } from "./board-model.js";
import { useMissionAction } from "./use-mission-action.js";

function parseSpendLimit(value: string) {
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value);
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

export type PlanComputer = { computerId: string; name: string };
export function GoalPlan({ detail, client, reload, computers = [] }: {
  detail: GoalDetail; client: AgentsMissionClient; reload: () => void; computers?: readonly PlanComputer[];
}) {
  const [tokens, setTokens] = useState("");
  const [spend, setSpend] = useState("");
  const [confirm, setConfirm] = useState(false);
  const action = useMissionAction();
  const plan = detail.plan;
  if (!plan) return null;
  const control = client.conductor;
  const state = detail.orchestration?.state;
  const allPaused = detail.orchestration?.allPaused === true;
  const costMinor = plan.stopAt.budgetMinor ?? parseSpendLimit(spend);
  const tokenCap = Number(tokens);
  const valid = /^\d{1,10}$/.test(tokens) && tokenCap <= 1_000_000_000 && costMinor !== null && costMinor <= 1_000_000_000;
  // The plan details show only while they need the owner (85.2 shows a running goal without them); Pause / Resume all
  // goals stays reachable while a goal runs, since that's when it's needed.
  const needsOwner = allPaused || state === "awaiting_approval" || state === "paused" || state === "expired";
  const pauseControl = state && control ? <>
    <Button tone="studio" size="sm" variant="outline" disabled={action.busy !== null}
      onClick={() => setConfirm(true)}>
      {allPaused ? "Resume all goals" : "Pause all goals"}
    </Button>
    {confirm && <StudioDialog open title={allPaused ? "Resume all goals?" : "Pause all goals?"}
      description={allPaused ? "Allow new approvals across this computer. Each paused plan needs approval again." : "This stops new conductor actions for every goal on this computer."}
      onClose={() => setConfirm(false)} footer={<>
        <Button tone="studio" variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
        <Button tone="studio" disabled={action.busy !== null}
          onClick={() => { setConfirm(false); action.run("pause", () => control.pauseAll({ paused: !allPaused }), "Couldn't change the pause setting.", reload); }}>
          {allPaused ? "Confirm resume" : "Confirm pause"}
        </Button>
      </>} />}
    {action.error && <p role="alert">{action.error}</p>}
  </> : null;
  if (!needsOwner) return pauseControl ? <div className="mc-row">{pauseControl}</div> : null;
  return (
    <section aria-label="Orchestration plan">
      <div className="mc-block-head"><span>Plan</span><span>{detail.goal.layersPlanned} layers</span></div>
      <ul className="sx-list">{plan.agentMix.map(entry => <li key={entry.harness}>{entry.count} × {harnessName(entry.harness)}</li>)}</ul>
      <p className="sx-meta">{plan.computerIds.map(id => computers.find(c => c.computerId === id)?.name ?? id).join(", ")}{plan.stopAt.budgetMinor !== null && ` · ${money(plan.stopAt.budgetMinor)} spend limit`}{plan.stopAt.maxHours ? ` · ${plan.stopAt.maxHours} hours` : ""}</p>
      {state === "approved" && <p role="status">Plan approved</p>}
      {state === "expired" && <p role="status">Plan time limit reached</p>}
      {(allPaused || state === "paused") && <p role="status">{allPaused ? "All goals paused" : "Goal paused"}</p>}
      {state && control && <>
        {!allPaused && (state === "awaiting_approval" || state === "paused") && <>
          {plan.stopAt.budgetMinor === null && <label>Spend limit (USD)<Input tone="studio" type="text" inputMode="decimal" value={spend} onChange={event => setSpend(event.target.value)} /></label>}
          <InfoTip label="Token limit for all work under this goal. The conductor pauses the goal at the limit." />
          <label>Token limit<Input tone="studio" type="number" min={0} max={1_000_000_000} value={tokens} onChange={event => setTokens(event.target.value)} /></label>
          <Button tone="studio" size="sm" disabled={action.busy !== null || !valid}
            onClick={() => action.run("approve", () => control.approve({ goalId: detail.goal.id, revision: detail.goal.revision, tokenCap, costMinor: costMinor! }), "Couldn't approve this plan. Refresh and review it again.", reload)}>Approve plan</Button>
        </>}
        {pauseControl}
      </>}
    </section>
  );
}
