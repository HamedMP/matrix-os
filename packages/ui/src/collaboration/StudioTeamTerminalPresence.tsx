import * as Popover from "@radix-ui/react-popover";
import { SquareTerminal, Users } from "lucide-react";
import type { ReactNode } from "react";
import type { CollaborationTeamTerminalParticipant, TeamTerminalProjection } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Pill } from "../studio/primitives/Pill.js";
import type { StudioTeamTerminalState } from "./studio-team-terminal.js";

const ROLE_LABEL = { owner: "Owner", editor: "Editor", viewer: "Viewer" } as const;
const VISIBLE_PARTICIPANTS = 3;

function ParticipantMark({ person }: { person: CollaborationTeamTerminalParticipant }) {
  return <span aria-hidden="true" className="st-team-terminal-mark" data-role={person.role}>
    {Array.from(person.displayName.trim())[0]?.toLocaleUpperCase() ?? "?"}
  </span>;
}

function Participants({ participants, actorId }: { participants: readonly CollaborationTeamTerminalParticipant[]; actorId: string }) {
  return <ul className="st-team-terminal-people" aria-label="People in this terminal">
    {participants.map((person) => <li key={person.actorId}>
      <ParticipantMark person={person} />
      <span className="st-team-terminal-person-name">{person.displayName}{person.actorId === actorId ? " (you)" : ""}</span>
      <span className="st-team-terminal-person-role">{ROLE_LABEL[person.role]}
        {person.typingAt ? " · recent input" : person.role === "owner" ? null : " · watching"}
      </span>
    </li>)}
  </ul>;
}

export function StudioTeamTerminalPeople({ participants, actorId, control }: {
  participants: readonly CollaborationTeamTerminalParticipant[];
  actorId: string;
  control: ReactNode;
}) {
  return <>
    <span className="st-team-terminal-count">
      <span className="st-team-terminal-stack" aria-hidden="true">
        {participants.slice(0, VISIBLE_PARTICIPANTS).map((person) => <ParticipantMark key={person.actorId} person={person} />)}
      </span>
      {participants.length} here
    </span>
    {control}
    <Popover.Root>
      <Popover.Trigger asChild><Button tone="studio" variant="outline" size="sm"><Users aria-hidden size={14} />People</Button></Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} collisionPadding={8} aria-label="People in this terminal"
          className="st-root st-menu st-team-terminal-roster ph-no-capture">
          <Participants participants={participants} actorId={actorId} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  </>;
}

type Props = {
  projection: TeamTerminalProjection;
  presence: StudioTeamTerminalState["presence"];
  actorId: string;
  isOwner: boolean;
  canControl: boolean;
  controlPending: boolean;
  watching: boolean;
  onControl(): void;
};

export function StudioTeamTerminalPresence({ projection, presence, actorId, isOwner, canControl, controlPending, watching, onControl }: Props) {
  const mode = presence?.inputMode ?? projection.inputMode;
  const participants = presence?.participants ?? [];
  const sharedInput = isOwner ? "Shared input: you and editors can type" : "Shared input: the owner and editors can type";
  const activity = watching ? "Watching only" : mode === "owner" ? "Owner has control" : sharedInput;
  const control = isOwner && canControl && mode === "shared" ? <Button tone="studio" size="sm" disabled={controlPending}
    onClick={onControl}>Take control</Button> : null;
  return <header className="st-team-terminal-header">
    <div className="st-team-terminal-title-row">
      <SquareTerminal className="st-team-terminal-icon" aria-hidden size={18} />
      <div className="st-team-terminal-title">
        <div><h2>{projection.terminalName}</h2><Pill tone="info">Shared</Pill></div>
        <p>{[projection.owner.displayName, projection.computerLabel, activity].filter(Boolean).join(" · ")}</p>
      </div>
      <div className="st-team-terminal-actions">
        {participants.length > 0 ? <StudioTeamTerminalPeople participants={participants} actorId={actorId} control={control} /> : control}
      </div>
    </div>
    {participants.length > 0 ? <Participants participants={participants.slice(0, VISIBLE_PARTICIPANTS)} actorId={actorId} /> : null}
  </header>;
}

/** Each connected actor sees the state that applies to their role. */
export function StudioTeamTerminalInputControl({ watching, isOwner, canControl, paused, pending, request, onHandBack }: {
  watching: boolean;
  isOwner: boolean;
  canControl: boolean;
  paused: boolean;
  pending: boolean;
  request?: { owner: string; notice?: StudioTeamTerminalState["requestNotice"]; send(): void };
  onHandBack(): void;
}) {
  if (!watching && !paused) return null;
  return <section className="st-team-terminal-control" aria-label="Terminal input control"
    data-control={watching ? "viewer" : isOwner ? "owner" : "paused"}>
    <h3>{watching ? "Read only" : isOwner ? "You took control" : "Owner has control"}</h3>
    <div className="st-team-terminal-control-state">
      <p>{watching ? "You are viewing. Only editors and the owner can type." : isOwner
        ? "You have control. Editors are paused." : "Owner has control. Your typing is paused."}</p>
      {!watching && isOwner && canControl ? <Button tone="studio" size="sm" disabled={pending}
        onClick={onHandBack}>Hand back</Button> : null}
      {!watching && !isOwner && request ? <Button tone="studio" variant="outline" size="sm" disabled={pending}
        onClick={request.send}>Ask for control</Button> : null}
    </div>
    {watching ? <>
      <Input tone="studio" aria-label="Input is off for viewers" placeholder="Input is off for viewers" disabled />
      <p className="st-team-terminal-note">Typing, paste, resize and stop are blocked for viewers.</p>
    </> : isOwner ? <p className="st-team-terminal-note">Hand back resumes shared input for every editor.</p>
      : <>
        <Input tone="studio" aria-label="Input is paused" placeholder="Input is paused" disabled />
        {request ? <p className="st-team-terminal-note">Asking grants nothing by itself. {request.owner} decides.</p> : null}
        {request?.notice ? <p role="status">{request.notice === "sent" ? "Request sent." : "Couldn’t ask for control."}</p> : null}
      </>}
  </section>;
}
