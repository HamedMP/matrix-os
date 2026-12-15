import { AGENT_MARK_LETTERS, AGENT_MARK_NAMES, type AgentMarkKind } from "./primitive-model.js";

/** Figma Agent mark `3030:227`: harness marks are letter tiles, no vendor logos in chrome. */
export function AgentMark({ agent }: { agent: AgentMarkKind }) {
  return <span className="st-agent-mark" data-agent={agent} role="img" aria-label={AGENT_MARK_NAMES[agent]}>{AGENT_MARK_LETTERS[agent]}</span>;
}
