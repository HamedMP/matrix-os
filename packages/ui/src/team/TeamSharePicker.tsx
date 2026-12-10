import { useId, useRef, useState } from "react";
import { Button } from "../Button.js";
import { Checkbox } from "../Checkbox.js";
import { Input } from "../Input.js";
import { RadioGroup, RadioGroupItem } from "../RadioGroup.js";
import "./team-share-picker.css";

export type TeamShareResource = {
  id: string;
  runtimeId: string;
  /** The producer's inventory revision, resource revision or terminal incarnation. */
  version: string;
  name: string;
  computerName: string;
} & ({ kind: "folder"; path: string } | { kind: "project" | "chat" | "terminal" });

export interface TeamShareSelection {
  organizationId: string;
  resource: Pick<TeamShareResource, "kind" | "id" | "runtimeId" | "version">;
  role: "viewer" | "editor";
  audience: { kind: "people"; actorIds: string[] } | { kind: "organization" };
}

export interface TeamSharePickerProps {
  organization: { id: string; name: string };
  resource: TeamShareResource;
  members: readonly { actorId: string; displayName: string }[];
  /** The host has verified the producer for this exact resource and organization. */
  ready: boolean;
  /** Revalidate the resource binding and publish the selected grant through the owning service. */
  onConfirm(selection: TeamShareSelection): Promise<void>;
}

const MAX_RECIPIENTS = 32;
const resourceSummary = {
  folder: "They can see this folder and its shared contents. Access to parent and sibling folders stays as it is.",
  project: "They can see this project's shared files, chats and other contents.",
  chat: "They can see this chat's shared history and team discussion. Drafts stay private.",
  terminal: "They can watch this terminal's output, including any secrets printed here.",
};
const editorSummary = {
  folder: "Editors can change files within this folder.",
  project: "Editors can work within this project.",
  chat: "Editors can post to the team and ask the agent when available.",
  terminal: "Editors can run commands with the same permissions as the shell user on this computer.",
};

/** Shared content for the Studio Share popover, anchored by the resource's host. */
export function TeamSharePicker(props: TeamSharePickerProps) {
  const { organization, resource } = props;
  const version = JSON.stringify([organization.id, resource.runtimeId, resource.kind, resource.id, resource.version]);
  return <ShareChoice key={version} {...props} />;
}

function ShareChoice({ organization, resource, members, ready, onConfirm }: TeamSharePickerProps) {
  const titleId = useId();
  const [audience, setAudience] = useState<TeamShareSelection["audience"]["kind"]>("people");
  const [role, setRole] = useState<TeamShareSelection["role"]>("viewer");
  const [actors, setActors] = useState<string[]>([]);
  const [status, setStatus] = useState<"idle" | "pending" | "shared" | "error">("idle");
  const inFlight = useRef(false);
  const selected = new Set(actors);
  const actorIds = members.filter(({ actorId }) => selected.has(actorId)).map(({ actorId }) => actorId);
  const locked = !ready || status === "pending" || status === "shared";
  const canShare = !locked && (audience === "organization" || actorIds.length > 0);

  const confirm = async () => {
    if (!canShare || inFlight.current) return;
    inFlight.current = true;
    setStatus("pending");
    try {
      const { kind, id, runtimeId, version } = resource;
      await onConfirm({
        resource: { kind, id, runtimeId, version }, organizationId: organization.id, role,
        audience: audience === "organization" ? { kind: "organization" } : { kind: "people", actorIds },
      });
      setStatus("shared");
    } catch (error: unknown) {
      console.warn("[team] share could not be confirmed", error instanceof Error ? error.name : "UnknownError");
      setStatus("error");
    } finally { inFlight.current = false; }
  };

  return (
    <section className="ph-no-capture team-share-picker" aria-labelledby={titleId}>
      <header>
        <h2 id={titleId}>Share {resource.name}</h2>
        <p>{resource.computerName} · {organization.name}</p>
        {resource.kind === "folder" ? <p className="team-share-picker-path">{resource.path}</p> : null}
      </header>
      <div className="team-share-picker-fields">
        <RadioGroup aria-label="Share with" value={audience} disabled={locked}
          onValueChange={(value) => setAudience(value === "organization" ? "organization" : "people")}>
          <label><RadioGroupItem tone="studio" value="people" />People</label>
          <label><RadioGroupItem tone="studio" value="organization" />Everyone in {organization.name}</label>
        </RadioGroup>
        {audience === "people" ? <ShareRecipients members={members} actorIds={actorIds} disabled={locked} onChange={setActors} /> : null}
        <RadioGroup aria-label="Access role" value={role} disabled={locked}
          onValueChange={(value) => setRole(value === "editor" ? "editor" : "viewer")}>
          <label><RadioGroupItem tone="studio" value="viewer" />Viewer</label>
          <label><RadioGroupItem tone="studio" value="editor" />Editor</label>
        </RadioGroup>
        <ShareSummary kind={resource.kind} role={role} />
      </div>
      <footer>
        {!ready ? <p role="status">Sharing is unavailable for this resource.</p> : null}
        {status === "error" ? <p role="alert">Couldn’t share this resource. Review the audience and try again.</p> : null}
        <Button tone="studio" size="md" disabled={!canShare} onClick={() => void confirm()}>
          {status === "pending" ? "Sharing…" : status === "shared" ? "Shared" : "Share"}
        </Button>
      </footer>
    </section>
  );
}

function ShareRecipients({ members, actorIds, disabled, onChange }: {
  members: TeamSharePickerProps["members"];
  actorIds: string[];
  disabled: boolean;
  onChange(actorIds: string[]): void;
}) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLocaleLowerCase();
  const visibleMembers = members.filter(({ displayName }) => displayName.toLocaleLowerCase().includes(search));
  const selected = new Set(actorIds);
  const atLimit = actorIds.length >= MAX_RECIPIENTS;
  const toggle = (actorId: string, checked: boolean) => {
    const next = new Set(actorIds);
    if (checked && !atLimit) next.add(actorId);
    if (!checked) next.delete(actorId);
    onChange([...next]);
  };

  return <div className="team-share-picker-people">
    <Input tone="studio" type="search" aria-label="Find people" placeholder="Find people" value={query} disabled={disabled}
      onChange={(event) => setQuery(event.target.value)} />
    <ul aria-label="People in this organization">
      {visibleMembers.map((member) => {
        const checked = selected.has(member.actorId);
        return <li key={member.actorId}><label>
          <Checkbox tone="studio" checked={checked} disabled={disabled || (!checked && atLimit)}
            onCheckedChange={(next) => toggle(member.actorId, next === true)} />
          <span>{member.displayName}</span>
        </label></li>;
      })}
    </ul>
    {visibleMembers.length === 0 ? <p>{search ? "No matching people." : "No people available to share with."}</p> : null}
    {actorIds.length > 0 ? <p>{actorIds.length} selected</p> : null}
  </div>;
}

function ShareSummary({ kind, role }: { kind: TeamShareResource["kind"]; role: TeamShareSelection["role"] }) {
  return <div className="team-share-picker-summary">
    <h3>What they’ll see</h3>
    <p>{resourceSummary[kind]}</p>
    <p>{role === "editor" ? editorSummary[kind] : "Viewers can look without making changes."}</p>
    <p>{kind === "terminal" ? "Link sharing is off for terminals." : "Link sharing is off."}</p>
  </div>;
}
