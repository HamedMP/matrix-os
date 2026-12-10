import { Folder, MessageSquare, Terminal } from "lucide-react";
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
  /** Revalidate and publish. Reject with AbortError on deliberate cancellation of the host's review. */
  onConfirm(selection: TeamShareSelection): Promise<void>;
  onDismiss?(): void;
  confirmationError?(error: unknown): string | undefined;
}

const MAX_RECIPIENTS = 32;
const resourceSummary = {
  folder: "They can see this folder and its shared contents. Access to parent and sibling folders stays as it is.",
  project: "They can see this project's shared files, chats and other contents.",
  chat: "They can see this chat's shared history and team discussion. Drafts stay private.",
  terminal: "They can watch this terminal’s current screen and new output.",
};
const editorSummary = {
  folder: "Editors can change files within this folder.",
  project: "Editors can work within this project.",
  chat: "Editors can post to the team and ask the agent when available.",
  terminal: "Editors can type and paste when shared input is enabled.",
};
const resourceIcons = { folder: Folder, project: Folder, chat: MessageSquare, terminal: Terminal };
type ShareStatus = "idle" | "pending" | "shared" | "error";

/** Shared content for the Studio Share popover, anchored by the resource's host. */
export function TeamSharePicker(props: TeamSharePickerProps) {
  const { organization, resource } = props;
  const version = JSON.stringify([organization.id, resource.runtimeId, resource.kind, resource.id, resource.version]);
  return <ShareChoice key={version} {...props} />;
}

function useShareConfirmation(onConfirm: TeamSharePickerProps["onConfirm"], confirmationError: TeamSharePickerProps["confirmationError"]) {
  const [status, setStatus] = useState<ShareStatus>("idle");
  const [failureMessage, setFailureMessage] = useState<string>();
  const inFlight = useRef(false);

  const submit = async (selection: TeamShareSelection) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setStatus("pending");
    try {
      await onConfirm(selection);
      setStatus("shared");
    } catch (error: unknown) {
      if ((error instanceof Error || error instanceof DOMException) && error.name === "AbortError") {
        setStatus("idle");
        return;
      }
      console.warn("[team] share could not be confirmed", error instanceof Error ? error.name : "UnknownError");
      setFailureMessage(confirmationError?.(error));
      setStatus("error");
    } finally { inFlight.current = false; }
  };

  return { status, submit, failureMessage };
}

function ShareChoice({ organization, resource, members, ready, onConfirm, onDismiss, confirmationError }: TeamSharePickerProps) {
  const titleId = useId();
  const [audience, setAudience] = useState<TeamShareSelection["audience"]["kind"]>("people");
  const [role, setRole] = useState<TeamShareSelection["role"]>("viewer");
  const [terminalConsent, setTerminalConsent] = useState(false);
  const [actors, setActors] = useState<string[]>([]);
  const { status, submit, failureMessage } = useShareConfirmation(onConfirm, confirmationError);
  const selected = new Set(actors);
  const actorIds = members.filter(({ actorId }) => selected.has(actorId)).map(({ actorId }) => actorId);
  const locked = !ready || status === "pending" || status === "shared";
  const needsTerminalConsent = resource.kind === "terminal" && audience === "organization" && role === "editor";
  const canShare = !locked && (audience === "organization" || actorIds.length > 0)
    && (!needsTerminalConsent || terminalConsent);
  const ResourceIcon = resourceIcons[resource.kind];
  const actionLabel = shareActionLabel(audience, organization.name, actorIds.length);

  const confirm = () => {
    if (!canShare) return;
    const { kind, id, runtimeId, version } = resource;
    void submit({
      resource: { kind, id, runtimeId, version }, organizationId: organization.id, role,
      audience: audience === "organization" ? { kind: "organization" } : { kind: "people", actorIds },
    });
  };

  return (
    <section className="ph-no-capture team-share-picker" aria-labelledby={titleId}>
      <header>
        <span className="team-share-picker-icon"><ResourceIcon size={16} aria-hidden /></span>
        <div>
          <h2 id={titleId}>Share {resource.name}</h2>
          <p>{resource.computerName} · {organization.name}</p>
          {resource.kind === "folder" ? <ShareFolderPath path={resource.path} /> : null}
        </div>
      </header>
      <div className="team-share-picker-fields">
        <RadioGroup aria-label="Share with" value={audience} disabled={locked}
          onValueChange={(value) => { setAudience(value === "organization" ? "organization" : "people"); setTerminalConsent(false); }}>
          <label><RadioGroupItem tone="studio" value="people" />People</label>
          <label><RadioGroupItem tone="studio" value="organization" />Everyone in {organization.name}</label>
        </RadioGroup>
        {audience === "people" ? <ShareRecipients members={members} actorIds={actorIds} disabled={locked} onChange={setActors} /> : null}
        <RadioGroup aria-label="Access role" value={role} disabled={locked}
          onValueChange={(value) => { setRole(value === "editor" ? "editor" : "viewer"); setTerminalConsent(false); }}>
          <label><RadioGroupItem tone="studio" value="viewer" />Viewer</label>
          <label><RadioGroupItem tone="studio" value="editor" />Editor</label>
        </RadioGroup>
        <ShareSummary kind={resource.kind} role={role} />
        {resource.kind === "terminal" ? <TerminalShareWarning computerName={resource.computerName}
          organizationName={organization.name} requiresConsent={needsTerminalConsent} consent={terminalConsent}
          disabled={locked} onConsent={setTerminalConsent} /> : null}
      </div>
      <ShareFooter ready={ready} status={status} disabled={!canShare} actionLabel={actionLabel} failureMessage={failureMessage} onShare={confirm} onDismiss={onDismiss} />
    </section>
  );
}

function ShareFooter({ ready, status, disabled, actionLabel, failureMessage, onShare, onDismiss }: {
  ready: boolean;
  status: ShareStatus;
  disabled: boolean;
  actionLabel: string;
  failureMessage?: string;
  onShare(): void;
  onDismiss: TeamSharePickerProps["onDismiss"];
}) {
  return <footer>
    {!ready ? <p role="status">Sharing is unavailable for this resource.</p> : null}
    {status === "error" ? <p role="alert">{failureMessage ?? "Couldn’t share this resource. Review the audience and try again."}</p> : null}
    {onDismiss ? <Button tone="studio" variant="outline" size="md" disabled={status === "pending"} onClick={onDismiss}>Cancel</Button> : null}
    <Button tone="studio" size="md" disabled={disabled} onClick={onShare}>
      {status === "pending" ? "Sharing…" : status === "shared" ? "Shared" : actionLabel}
    </Button>
  </footer>;
}

function shareActionLabel(audience: TeamShareSelection["audience"]["kind"], organizationName: string, count: number): string {
  if (audience === "organization") return `Share with everyone in ${organizationName}`;
  if (count === 0) return "Share";
  return `Share with ${count} ${count === 1 ? "person" : "people"}`;
}

function ShareFolderPath({ path }: { path: string }) {
  const rooted = /^(?:~(?:[/\\]|$)|[/\\]|[a-z]:[/\\])/i.test(path);
  const display = path === "" ? "~" : rooted ? path : `~/${path}`;
  return <p className="team-share-picker-path" title={display}>{display}</p>;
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
    {atLimit ? <p>You can share with up to {MAX_RECIPIENTS} people at a time.</p> : null}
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

function TerminalShareWarning({ computerName, organizationName, requiresConsent, consent, disabled, onConsent }: {
  computerName: string;
  organizationName: string;
  requiresConsent: boolean;
  consent: boolean;
  disabled: boolean;
  onConsent(checked: boolean): void;
}) {
  return <div className="team-share-picker-warning">
    <h3>Full shell access on {computerName}</h3>
    <p>Editors can run commands with the same permissions as the shell user. Viewers see all output, including any secrets printed.</p>
    {requiresConsent ? <label className="team-share-picker-consent">
      <Checkbox tone="studio" checked={consent} disabled={disabled} onCheckedChange={(checked) => onConsent(checked === true)} />
      <span>Allow everyone in {organizationName} to run commands in this terminal.</span>
    </label> : null}
  </div>;
}
