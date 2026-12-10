import { createTeamTerminalRequests, readTeamTerminalSharePreflight } from "@matrix-os/client";
import type { CollaborationTeamTerminalDecideControlAction, TeamTerminalOwnerEntry } from "@matrix-os/contracts";
import { useRef, useState } from "react";
import { Button } from "../Button.js";
import { randomUUID } from "../random-uuid.js";
import { Pill } from "../studio/primitives/Pill.js";
import { StudioTeamTerminalPeople } from "./StudioTeamTerminalPresence.js";
import type { CollaborationDirectApi } from "./direct-api.js";
import "./studio-team-terminal.css";

type Props = {
  api: CollaborationDirectApi;
  actorId: string;
  organizationId: string;
  resource: { id: string; version: string; runtimeId: string };
  entry: TeamTerminalOwnerEntry;
};

export function StudioTerminalOwnerPresence({ api, actorId, organizationId, resource, entry }: Props) {
  const [status, setStatus] = useState<"idle" | "pending" | "error">("idle");
  const inFlight = useRef(false);
  const mark = entry.marks.filter((input) => input.enter).at(-1);
  const lastActor = entry.participants.find((person) => person.actorId === mark?.actorId)?.displayName;
  const request = entry.inputMode === "owner" ? entry.controlRequest : undefined;
  const requester = entry.participants.find((person) => person.actorId === request?.actorId && person.role === "editor");

  const changeControl = async (decision?: CollaborationTeamTerminalDecideControlAction["decision"]) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setStatus("pending");
    const mode = decision === "dismiss" || entry.inputMode === "shared" ? "owner" : "shared";
    try {
      const expectedSession = { actorId, runtimeId: resource.runtimeId, organizationId };
      const preflight = await readTeamTerminalSharePreflight(api, { ...expectedSession, terminalId: resource.id,
        expectedTerminalIncarnation: resource.version });
      if (!preflight.eligible || preflight.existingScopeId !== entry.scopeId || preflight.existingLifecycle !== "shared") {
        throw new Error("Shared terminal changed");
      }
      const requests = createTeamTerminalRequests(entry.scopeId, (verb, path, body) =>
        api.direct.request(entry.scopeId, verb, path, body, undefined, undefined, expectedSession));
      const projection = await requests.read();
      if (projection.scopeId !== entry.scopeId || projection.owner.actorId !== actorId || projection.role !== "owner"
        || projection.status !== "active") throw new Error("Shared terminal changed");
      const { incarnation } = projection;
      if (decision && (!request || request.incarnation !== incarnation || projection.inputMode !== "owner")) {
        throw new Error("Shared terminal request changed");
      }
      if (decision || projection.inputMode !== mode) {
        const clientRequestId = randomUUID();
        const result = decision && request
          ? await requests.decideControlRequest({ incarnation, requestId: request.id, decision, clientRequestId })
          : await requests.setInputMode({ incarnation, mode, clientRequestId });
        if (result.scopeId !== entry.scopeId || result.incarnation !== incarnation || result.inputMode !== mode) {
          throw new Error("Shared terminal control changed");
        }
      }
      setStatus("idle");
    } catch (error: unknown) {
      console.warn("[terminal-share] owner control unavailable", error instanceof Error ? error.name : "UnknownError");
      setStatus("error");
    } finally { inFlight.current = false; }
  };

  return <span className="st-team-terminal-actions ph-no-capture">
    {status === "error" ? <span role="status">Couldn’t change control.</span> : null}
    {lastActor ? <Pill tone="info">{lastActor} pressed Enter</Pill> : null}
    <StudioTeamTerminalPeople participants={entry.participants} actorId={actorId} control={
      requester ? <span className="st-team-terminal-actions" aria-label="Terminal control request">
        <span>{requester.displayName} asks for control</span>
        <Button tone="studio" variant="outline" size="sm" disabled={status === "pending"} onClick={() => void changeControl("dismiss")}>
          Not now
        </Button>
        <Button tone="studio" size="sm" disabled={status === "pending"} onClick={() => void changeControl("hand_back")}>
          Hand back
        </Button>
      </span> : <Button tone="studio" size="sm" disabled={status === "pending"} onClick={() => void changeControl()}>
        {entry.inputMode === "owner" ? "Hand back" : "Take control"}
      </Button>
    } />
  </span>;
}
