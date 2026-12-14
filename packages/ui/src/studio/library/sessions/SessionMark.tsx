import { Terminal } from "lucide-react";
import { AgentLogo } from "../../../agent-logo.js";
import { isAgentLogoKind } from "../../../agent-logo-kind.js";
import { RabbitGlyph } from "../../../matrix-agent/RabbitGlyph.js";
import { sessionHarness } from "./harness.js";

/** Uses the same artwork as the existing Matrix and Herdr agent surfaces. */
export function SessionMark({ driver, label, size = 19, terminal = !driver && label === "Terminal" }: {
  driver?: string | null;
  label: string;
  size?: number;
  terminal?: boolean;
}) {
  if (terminal) return <Terminal size={size - 2} aria-hidden />;
  const { logo } = sessionHarness(driver);
  if (logo === "matrix" || (!driver && label === "Matrix Chat")) {
    return <span className="st-lib-session-rabbit" style={{ width: size, height: size }}><RabbitGlyph size={size - 5} /></span>;
  }
  return <AgentLogo label={label} size={size} kind={isAgentLogoKind(logo) ? logo : undefined} />;
}
