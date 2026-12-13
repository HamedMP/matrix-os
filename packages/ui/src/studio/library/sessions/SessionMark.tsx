import { Terminal } from "lucide-react";
import { AgentLogo } from "../../../agent-logo.js";
import { isAgentLogoKind } from "../../../agent-logo-kind.js";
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
  return <AgentLogo label={label} size={size} kind={isAgentLogoKind(logo) ? logo : undefined} />;
}
