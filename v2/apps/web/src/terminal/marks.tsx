import type { TerminalFacts } from "@mos/contracts";
import { HarnessIcon } from "@mos/ui/components/harness-icon";
import { StateMark } from "@mos/ui/components/state-mark";
import type { Status } from "@mos/ui/components/status";
import { Terminal } from "lucide-react";

import { agentName } from "./agents";
import { paneAgent } from "./facts";
import type { PaneState } from "./xterm-host";

export const SessionMark = ({ facts }: { facts: TerminalFacts | undefined }) => {
  const agent = paneAgent(facts);
  if (!agent) return <Terminal aria-label="Shell" />;
  if (agent.harness) return <HarnessIcon harness={agent.harness} />;
  const name = agentName(facts);
  return (
    <span
      title={name}
      aria-label={name}
      className="grid size-4 shrink-0 place-items-center rounded-sm bg-muted text-caption font-semibold text-muted-foreground"
    >
      {name[0]}
    </span>
  );
};

export const sessionKind = agentName;

export const paneStatus = (facts: TerminalFacts | undefined, state?: PaneState): Status => {
  if (state?.kind === "starting" || state?.kind === "reconnecting") return "working";
  if (state?.kind === "ended" && state.end.reason !== "exited") return "failed";
  return paneAgent(facts)?.status ?? "idle";
};

export const PaneStateMark = ({ facts, state }: { facts: TerminalFacts | undefined; state?: PaneState }) => (
  <StateMark status={paneStatus(facts, state)} />
);
