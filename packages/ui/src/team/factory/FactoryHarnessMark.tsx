import { codingAgentArtworkSrc } from "../../coding-agent-artwork.js";
import "./factory.css";

const HARNESS_NAMES = { claude: "Claude Code", codex: "Codex" } as const;

/** Figma Studio/Agent mark (3030:230): a 16 px brand tile with the harness logo. */
export function FactoryHarnessMark({ agent }: { agent: "claude" | "codex" | "antigravity" }) {
  if (agent === "antigravity") {
    return <img alt="Antigravity" width={16} height={16} src={codingAgentArtworkSrc("/agents/settings/antigravity.png")} />;
  }
  return <i className="fx-agent-tile" data-agent={agent} role="img" aria-label={HARNESS_NAMES[agent]} title={HARNESS_NAMES[agent]} />;
}
