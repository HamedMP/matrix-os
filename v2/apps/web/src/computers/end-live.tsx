import { TerminalsError, terminalLabel } from "@mos/client";
import type { ComputerId, LiveTerminal } from "@mos/contracts";
import { AlertDialog } from "@mos/ui/components/alert-dialog";
import { useState } from "react";

import { computersPort } from "./use-computers";

export type EndRequest = {
  readonly computerId: ComputerId;
  readonly computerName: string;
  readonly terminal: LiveTerminal;
};

export const useEndLive = () => {
  const [request, setRequest] = useState<EndRequest | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const end = async (target: EndRequest) => {
    const terminals = computersPort().terminals(target.computerId);
    const sessionId = target.terminal.sessionId;
    if (!terminals || !sessionId) return;
    try {
      await terminals.end(sessionId);
      setProblem(null);
    } catch (error) {
      if (!(error instanceof TerminalsError)) throw error;
      setProblem(
        error.reason === "rejected"
          ? `${terminalLabel(target.terminal)} had already stopped.`
          : `${target.computerName} is not reachable. Nothing was ended.`,
      );
    }
  };

  const label = request ? terminalLabel(request.terminal) : "";
  const dialog = (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) setRequest(null);
      }}
      title={`End ${label}?`}
      description={
        request
          ? `This stops ${label} on ${request.computerName}${request.terminal.agent ? ", along with its agent's work in progress" : ""}. Every app attached to it loses it too.`
          : ""
      }
      confirmLabel="End terminal"
      onConfirm={() => {
        if (request) void end(request);
      }}
    />
  );

  return { ask: setRequest, dialog, problem };
};
