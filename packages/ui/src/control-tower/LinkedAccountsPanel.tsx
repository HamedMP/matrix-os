"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AtSign, GitBranch, Hash, Info } from "lucide-react";
import {
  GithubLoginSchema, LINEAR_MATCH_EXPLANATION, SLACK_LINK_INSTRUCTIONS,
  type LinkedAccountsResponse, type LinkedPerson,
} from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { controlTowerErrorText, type ControlTowerClient } from "./client.js";
import { GITHUB_CHIP, LINEAR_CHIP, SLACK_CHIP, orderLinkedPeople, steerSummary, type LinkChip } from "./identity-model.js";
import { ActionButton, EmployeeAvatar, PanelClose, Skeleton, StatusPill } from "./primitives.js";

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: LinkedAccountsResponse };

/**
 * Linked accounts: who in the factory's projects can steer from Slack, Linear
 * and GitHub, with the fixes each person can make. Members fix only their own
 * links; the owner can fix anyone's and pick a member's Linear user.
 */
export function LinkedAccountsPanel({ client, owner, onClose }: { client: ControlTowerClient; owner: boolean; onClose(): void }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  // Counts saved link changes: a read that started before a save would show the old links again, so it is dropped.
  const saves = useRef(0);
  useEffect(() => {
    let alive = true;
    const startedAt = saves.current;
    const current = () => alive && saves.current === startedAt;
    client.getLinkedAccounts().then(
      (data) => { if (current()) setLoad({ state: "ready", data }); },
      (error: unknown) => { if (current()) setLoad({ state: "error", message: controlTowerErrorText(error) }); },
    );
    return () => { alive = false; };
  }, [client, attempt]);
  // Links are often finished elsewhere (a Slack DM, another window): reload quietly when the user comes back.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") setAttempt((value) => value + 1); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const replace = (person: LinkedPerson) => {
    saves.current += 1;
    setLoad((current) => current.state === "ready"
    ? { state: "ready", data: { ...current.data, people: current.data.people.map((candidate) => candidate.userId === person.userId ? person : candidate) } }
    : current);
  };

  return <section aria-label="Linked accounts" style={{ display: "contents" }}>
    <header className="ct-panel__head">
      <span className="ct-section" style={{ gap: 2, flex: 1, minWidth: 0 }}>
        <h2 className="ct-panel__title">Linked accounts</h2>
        <span className="ct-quiet" style={{ fontSize: 13 }}>Who can steer employees from Slack, Linear and GitHub. Control Tower and Chat always work for project members.</span>
      </span>
      <PanelClose label="Close linked accounts" onClose={onClose} />
    </header>
    <div className="ct-panel__body">
      {load.state === "loading" ? <div className="ct-section" role="status" aria-label="Loading linked accounts">
        <Skeleton height={120} radius={14} /><Skeleton height={120} radius={14} />
      </div> : null}
      {load.state === "error" ? <div className="ct-section">
        <p className="ct-error" role="alert">{load.message}</p>
        <span><Button variant="secondary" onClick={() => { setLoad({ state: "loading" }); setAttempt((value) => value + 1); }}>Try again</Button></span>
      </div> : null}
      {load.state === "ready" ? <>
        {!load.data.platformReachable ? <p className="ct-note"><Info size={16} aria-hidden style={{ flexShrink: 0, marginTop: 1 }} />
          Slack and Linear could not be checked right now. GitHub links still show.</p> : null}
        <ul className="ct-section" aria-label="People">
          {orderLinkedPeople(load.data.people).map((person) => <li key={person.userId}>
            <PersonLinks client={client} person={person} owner={owner} repos={load.data.repos} onChange={replace} />
          </li>)}
        </ul>
      </> : null}
    </div>
    {load.state === "ready" && load.data.repos.length ? <footer className="ct-panel__foot">
      <span className="ct-muted" style={{ fontSize: 12, padding: "6px 6px" }}>GitHub write access is checked on {load.data.repos.join(", ")}.</span>
    </footer> : null}
  </section>;
}

function PersonLinks({ client, person, owner, repos, onChange }: {
  client: ControlTowerClient; person: LinkedPerson; owner: boolean; repos: readonly string[]; onChange(person: LinkedPerson): void;
}) {
  return <article className="ct-linked" aria-label={person.name}>
    <div className="ct-linked__top">
      <EmployeeAvatar name={person.name} size={36} />
      <span className="ct-section" style={{ gap: 2, minWidth: 0, flex: 1 }}>
        <span className="ct-linked__name">{person.name}
          <span className="ct-chip">{person.role === "owner" ? "Owner" : "Member"}</span>
          {person.self ? <span className="ct-chip">You</span> : null}
        </span>
        <span className="ct-muted" style={{ fontSize: 12 }}>{steerSummary(person)}</span>
      </span>
    </div>
    <SlackRow person={person} owner={owner} />
    <LinearRow client={client} person={person} owner={owner} onChange={onChange} />
    <GithubRow client={client} person={person} repos={repos} onChange={onChange} />
  </article>;
}

function LinkRow({ icon, label, chip, detail, children }: { icon: ReactNode; label: string; chip: LinkChip; detail?: string | null; children?: ReactNode }) {
  return <div className="ct-linked__row">
    <div className="ct-linked__line">
      <span className="ct-linked__service">{icon}{label}</span>
      {detail ? <span className="ct-mono ct-quiet ct-linked__detail">{detail}</span> : null}
      <StatusPill semantic={chip.semantic}>{chip.label}</StatusPill>
    </div>
    {children}
  </div>;
}

function SlackRow({ person, owner }: { person: LinkedPerson; owner: boolean }) {
  const help = person.slack.status === "not_linked" && (person.self || owner);
  return <LinkRow icon={<Hash size={14} aria-hidden />} label="Slack" chip={SLACK_CHIP[person.slack.status]}>
    {help ? <p className="ct-linked__help">{person.self ? SLACK_LINK_INSTRUCTIONS : `Ask ${person.name} to link Slack: ${SLACK_LINK_INSTRUCTIONS}`}</p> : null}
  </LinkRow>;
}

function useSave(onChange: (person: LinkedPerson) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (action: () => Promise<LinkedPerson>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      onChange(await action());
      return true;
    } catch (failure: unknown) {
      setError(controlTowerErrorText(failure));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, save };
}

/** One-field link form (a Linear email or a GitHub login) that clears itself after a successful save. */
function LinkForm({ inputLabel, buttonLabel, placeholder, type = "text", mono, maxLength, busy, validate, onSave, onCancel }: {
  inputLabel: string; buttonLabel: string; placeholder: string; type?: "text" | "email"; mono?: boolean; maxLength: number; busy: boolean;
  validate(value: string): boolean; onSave(value: string): Promise<boolean>; onCancel?(): void;
}) {
  const [value, setValue] = useState("");
  const trimmed = value.trim();
  const valid = validate(trimmed);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!valid || busy) return;
    if (await onSave(trimmed)) setValue("");
  };
  return <form className="ct-linked__fix" onSubmit={(event) => void submit(event)}>
    <Input className="ct-linked__input" type={type} value={value} maxLength={maxLength} autoComplete="off" spellCheck={false}
      style={mono ? { fontFamily: "var(--ct-mono)" } : undefined}
      placeholder={placeholder} aria-label={inputLabel} aria-invalid={trimmed !== "" && !valid} onChange={(event) => setValue(event.target.value)} />
    <Button type="submit" variant="secondary" disabled={!valid || busy} aria-label={buttonLabel}>{busy ? "Checking…" : "Link"}</Button>
    {onCancel ? <Button variant="ghost" onClick={onCancel}>Cancel</Button> : null}
  </form>;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const validGithubLogin = (value: string) => GithubLoginSchema.safeParse(value).success && !value.endsWith("[bot]");

function LinearRow({ client, person, owner, onChange }: { client: ControlTowerClient; person: LinkedPerson; owner: boolean; onChange(person: LinkedPerson): void }) {
  const { status, displayName } = person.linear;
  const { busy, error, save } = useSave(onChange);
  return <LinkRow icon={<AtSign size={14} aria-hidden />} label="Linear" chip={LINEAR_CHIP[status]} detail={displayName}>
    {status === "not_matched" && (person.self || owner) ? <p className="ct-linked__help">{LINEAR_MATCH_EXPLANATION}</p> : null}
    {status === "not_connected" ? <p className="ct-linked__help">Connect Linear to the factory to steer from Linear issues.</p> : null}
    {owner && status === "not_matched" ? <LinkForm inputLabel={`Linear email for ${person.name}`} buttonLabel={`Link ${person.name}'s Linear user`}
      placeholder="Their Linear email" type="email" maxLength={320} busy={busy} validate={(value) => EMAIL.test(value)}
      onSave={(email) => save(() => client.setLinearLink(person.userId, email))} /> : null}
    {owner && status === "manual" ? <span className="ct-linked__actions">
      <ActionButton onClick={busy ? undefined : () => void save(() => client.setLinearLink(person.userId, null))}>Remove Linear link</ActionButton>
    </span> : null}
    {error ? <p className="ct-error" role="alert">{error}</p> : null}
  </LinkRow>;
}

function GithubRow({ client, person, repos, onChange }: { client: ControlTowerClient; person: LinkedPerson; repos: readonly string[]; onChange(person: LinkedPerson): void }) {
  const { status, login } = person.github;
  const { busy, error, save } = useSave(onChange);
  const [editing, setEditing] = useState(false);
  const link = async (value: string) => {
    const done = await save(() => client.setGithubLink(person.userId, value));
    if (done) setEditing(false);
    return done;
  };
  return <LinkRow icon={<GitBranch size={14} aria-hidden />} label="GitHub" chip={GITHUB_CHIP[status]} detail={login}>
    {status === "no_write" && login ? <p className="ct-linked__help">{login} cannot write to {repos.join(", ") || "the factory's repo"}, so their PR comments count as information only.</p> : null}
    {person.canEdit && (editing || !login) ? <LinkForm inputLabel={`GitHub username for ${person.name}`} buttonLabel={`Link ${person.name}'s GitHub`}
      placeholder="GitHub username" mono maxLength={39} busy={busy} validate={validGithubLogin} onSave={link}
      onCancel={editing ? () => setEditing(false) : undefined} /> : null}
    {person.canEdit && login && !editing ? <span className="ct-linked__actions">
      <ActionButton onClick={busy ? undefined : () => setEditing(true)}>Change</ActionButton>
      <ActionButton onClick={busy ? undefined : () => void save(() => client.setGithubLink(person.userId, null))}>Remove</ActionButton>
    </span> : null}
    {error ? <p className="ct-error" role="alert">{error}</p> : null}
  </LinkRow>;
}
