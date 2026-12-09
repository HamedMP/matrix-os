import { codingAgentArtworkSrc } from "../../coding-agent-artwork.js";
import { AGENT_MARK_LETTERS, AGENT_MARK_NAMES, type AgentMarkKind } from "./primitive-model.js";

/** Marks drawn from a logo (Figma `logo/*` inside the tile); the others are letter tiles. */
const LOGO_MARKS: ReadonlySet<AgentMarkKind> = new Set(["claude", "codex", "opencode", "pi", "shell"]);

/**
 * Figma Studio/Agent mark `3030:251`: a 16 px r4 tile. Claude, Codex, OpenCode, Pi and Shell carry their
 * logo, Hermes and Matrix a letter, Antigravity its artwork on white.
 */
export function AgentMark({ agent }: { agent: AgentMarkKind }) {
  return <span className="st-agent-mark" data-agent={agent} role="img" aria-label={AGENT_MARK_NAMES[agent]}>
    {LOGO_MARKS.has(agent) ? <i className="st-agent-mark-logo" aria-hidden />
      : agent === "antigravity" ? <img className="st-agent-mark-art" alt="" width={12} height={12} src={codingAgentArtworkSrc("/agents/settings/antigravity.png")} />
        : AGENT_MARK_LETTERS[agent]}
  </span>;
}
