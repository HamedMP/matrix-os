import { useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { OrganizationGroup, OrganizationManagementRole } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { Switch } from "../studio/primitives/Switch.js";
import { draftSummary, INVITE_DRAFT_ERROR_COPY, parseEmailInput } from "./invite-model.js";

/** Frame L8.1 Invite people · email, link and role (3186:132999). */

const NO_TEAM = "__none__";
const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 12 };
const label: CSSProperties = { display: "block", fontSize: 13, fontWeight: 500, marginBottom: 6 };
const chip: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 8px", borderRadius: 999, border: "1px solid var(--matrix-border)", fontSize: 13 };

export interface InvitePeopleDialogProps {
  open: boolean;
  organizationName: string;
  groups: readonly OrganizationGroup[];
  /** False while the team_invite_links flag is off: the link section is hidden. */
  linksEnabled: boolean;
  /** True while `fde_fleets` is on: offers "Invite as a forward-deployed engineer". */
  fdeEnabled?: boolean;
  onClose(): void;
  onSend(draft: { emails: string[]; role: OrganizationManagementRole; groupIds: string[]; kind?: "email" | "fde" }): Promise<boolean>;
  onCreateLink(input: { role: OrganizationManagementRole; groupIds: string[]; requireApproval: boolean }): Promise<string | null>;
  onCopy?(text: string): void;
}

/** The native modal dialog focuses its first control, the email field, when it opens. */
export function InvitePeopleDialog(props: InvitePeopleDialogProps) {
  const ids = useId();
  const emailInput = useRef<HTMLInputElement>(null);
  const [emails, setEmails] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [role, setRole] = useState<OrganizationManagementRole>("org:member");
  const [groupId, setGroupId] = useState<string>(NO_TEAM);
  const [requireApproval, setRequireApproval] = useState(true);
  const [asFde, setAsFde] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showError, setShowError] = useState(false);
  const groupIds = groupId === NO_TEAM ? [] : [groupId];
  const summary = draftSummary({ emails, role, groupIds }, text);

  const commitText = () => {
    const parsed = parseEmailInput(text);
    if (parsed.valid.length > 0) setEmails((current) => [...new Set([...current, ...parsed.valid])]);
    setText(parsed.invalid.join(", "));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === "," || event.key === " ") {
      if (text.trim()) {
        event.preventDefault();
        commitText();
      }
    } else if (event.key === "Backspace" && !text && emails.length > 0) {
      setEmails((current) => current.slice(0, -1));
    }
  };
  const reset = () => {
    setEmails([]);
    setText("");
    setLink(null);
    setShowError(false);
  };
  const close = () => {
    reset();
    props.onClose();
  };
  const submit = async () => {
    const parsed = parseEmailInput(text);
    const all = [...new Set([...emails, ...parsed.valid])];
    if (summary.error) {
      setShowError(true);
      return;
    }
    setBusy(true);
    let sent = false;
    try {
      sent = await props.onSend({ emails: all, role: asFde ? "org:member" : role, groupIds, ...(asFde ? { kind: "fde" as const } : {}) });
    } finally {
      setBusy(false);
    }
    if (sent) close();
  };
  const createLink = async () => {
    setBusy(true);
    try {
      const url = await props.onCreateLink({ role, groupIds, requireApproval });
      if (url) setLink(url);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={props.open} onClose={close} tone="studio" aria-label={`Invite people to ${props.organizationName}`} style={{ width: "min(440px, calc(100vw - 32px))", padding: 16 }}>
      <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Invite people to {props.organizationName}</h2>
      <p style={{ ...muted, margin: "4px 0 16px" }}>They get {props.organizationName} apps, shared rabbits and the team board. Their own computers stay theirs.</p>

      <label htmlFor={`${ids}-emails`} style={label}>Emails</label>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, padding: 6, border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)" }} onClick={() => emailInput.current?.focus()}>
        {emails.map((email) => (
          <span key={email} style={chip} data-testid="invite-email-chip">
            {email}
            <button type="button" aria-label={`Remove ${email}`} onClick={() => setEmails((current) => current.filter((entry) => entry !== email))} style={{ border: "none", background: "transparent", cursor: "pointer", color: "inherit", padding: 0 }}>×</button>
          </span>
        ))}
        <input
          id={`${ids}-emails`}
          ref={emailInput}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={commitText}
          placeholder={emails.length ? "Add more, separated by commas" : "name@example.com"}
          aria-invalid={showError && summary.error === "invalid"}
          style={{ flex: 1, minWidth: 160, border: "none", outline: "none", background: "transparent", color: "inherit", fontSize: 13, padding: 4 }}
        />
      </div>
      {showError && summary.error ? <p role="alert" style={{ ...muted, color: "var(--matrix-destructive, var(--danger))", margin: "6px 0 0" }}>{INVITE_DRAFT_ERROR_COPY[summary.error]}</p> : null}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 14 }}>
        <div>
          <span style={label}>Role</span>
          <Select value={role} onValueChange={(value) => setRole(value as OrganizationManagementRole)}>
            <SelectTrigger aria-label="Role"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="org:member">Member</SelectItem>
              <SelectItem value="org:admin">Admin</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <span style={label}>Team</span>
          <Select value={groupId} onValueChange={setGroupId}>
            <SelectTrigger aria-label="Team"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_TEAM}>No team</SelectItem>
              {props.groups.map((group) => <SelectItem key={group.groupId} value={group.groupId}>{group.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      {props.fdeEnabled ? (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginTop: 12 }}>
          <div>
            <div style={{ fontSize: 13 }}>Invite as a forward-deployed engineer</div>
            <div style={muted}>They manage computers and apps for you, never read members' chats or files, and appear as "(FDE)".</div>
          </div>
          <Switch checked={asFde} onCheckedChange={setAsFde} label="Invite as a forward-deployed engineer" />
        </div>
      ) : null}

      {props.linksEnabled && !asFde ? (
        <section aria-label="Invite link" style={{ marginTop: 14, padding: 10, borderRadius: "var(--matrix-radius-md)", background: "var(--matrix-muted, transparent)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Or share an invite link</span>
            <span style={muted}>Expires in 7 days</span>
          </div>
          {link ? (
            <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
              <input readOnly value={link} aria-label="Invite link" style={{ flex: 1, fontSize: 12, padding: "6px 8px", border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)", background: "transparent", color: "inherit" }} />
              <Button size="sm" variant="secondary" onClick={() => props.onCopy?.(link)}>Copy</Button>
            </div>
          ) : (
            <div style={{ marginTop: 8 }}>
              <Button size="sm" variant="secondary" onClick={() => { void createLink(); }} disabled={busy}>Create invite link</Button>
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginTop: 10 }}>
            <div>
              <div style={{ fontSize: 13 }}>Ask an admin to approve link joins</div>
              <div style={muted}>Recommended for links posted in group chats.</div>
            </div>
            <Switch checked={requireApproval} onCheckedChange={setRequireApproval} label="Ask an admin to approve link joins" disabled={Boolean(link)} />
          </div>
        </section>
      ) : null}

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
        <Button size="sm" variant="ghost" onClick={close}>Cancel</Button>
        <Button size="sm" onClick={() => { void submit(); }} disabled={busy}>{summary.label}</Button>
      </div>
    </Dialog>
  );
}
