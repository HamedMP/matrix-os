import { AgentInstallations, type AgentInstallation, type ComputerId } from "@mos/contracts";

import { TerminalsError, type TerminalsPort } from "./local/port.ts";

export const listPortAgents = async (
  port: TerminalsPort | undefined | null,
  computerId: ComputerId,
): Promise<readonly AgentInstallation[]> => {
  if (!port?.listAgents) throw new TerminalsError("unavailable");
  return AgentInstallations.parse(await port.listAgents(computerId));
};
