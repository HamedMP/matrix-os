import { Rabbit } from "lucide-react";
import { useRegistry } from "../registry/create-registry.js";
import { topBarAgentSlot, visibleEntries, type ActiveContext, type TopBarAgent } from "../registry/index.js";

const LABEL: Record<string, string> = { idle: "Matrix", working: "Matrix is working", "needs-you": "Matrix needs you", open: "Matrix (open)" };

function AgentButton({ agent, context }: { agent: TopBarAgent; context: ActiveContext }) {
  const state = agent.useState();
  return (
    <button type="button" className="st-agent-btn" data-state={state} aria-label={LABEL[state] ?? "Matrix"} aria-pressed={state === "open"} onClick={() => agent.open(context)}>
      <Rabbit aria-hidden strokeWidth={1.75} />
      {state === "needs-you" ? <span className="st-rail-badge" aria-hidden /> : null}
    </button>
  );
}

/**
 * Figma 18.7 Top bar rabbit states `3084:32753`: idle, working, needs-you; Forest on light, Sentinel on
 * dark (CSS). Hidden until WS-14 registers the agent in `topBar.agentSlot`.
 */
export function MatrixAgentButton({ context, isFlagOn }: { context: ActiveContext; isFlagOn: (flag: string) => boolean }) {
  const [agent] = visibleEntries(useRegistry(topBarAgentSlot), isFlagOn);
  return agent ? <AgentButton agent={agent} context={context} /> : null;
}
