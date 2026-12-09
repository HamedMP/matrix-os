import { ChatImportSourceIcon } from "../../chat/ChatImportSource.js";
import { codingAgentArtworkSrc } from "../../coding-agent-artwork.js";

export function FactoryHarnessMark({ agent }: { agent: "claude" | "codex" | "antigravity" }) {
  if (agent === "antigravity") {
    return <img alt="Antigravity" width={16} height={16} src={codingAgentArtworkSrc("/agents/settings/antigravity.png")} />;
  }
  return <ChatImportSourceIcon harness={agent} imported={false} size={16} />;
}
