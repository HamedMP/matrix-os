import type { TerminalFacts } from "@mos/contracts";
import { HarnessIcon, harnessNames } from "@mos/ui/components/harness-icon";
import { StateMark } from "@mos/ui/components/state-mark";
import type { Status } from "@mos/ui/components/status";
import { Terminal } from "lucide-react";

import { paneAgent } from "./facts";
import type { PaneState } from "./xterm-host";

export const SessionMark = ({ facts }: { facts: TerminalFacts | undefined }) => {
  const agent = paneAgent(facts);
  return agent ? <HarnessIcon harness={agent.harness} /> : <Terminal aria-label="Shell" />;
};

export const sessionKind = (facts: TerminalFacts | undefined) => {
  const agent = paneAgent(facts);
  return agent ? harnessNames[agent.harness] : "Shell";
};

export const paneStatus = (facts: TerminalFacts | undefined, state?: PaneState): Status => {
  if (state?.kind === "starting" || state?.kind === "reconnecting") return "working";
  if (state?.kind === "ended" && state.end.reason !== "exited") return "failed";
  return paneAgent(facts)?.status ?? "idle";
};

export const PaneStateMark = ({ facts, state }: { facts: TerminalFacts | undefined; state?: PaneState }) => (
  <StateMark status={paneStatus(facts, state)} />
);
