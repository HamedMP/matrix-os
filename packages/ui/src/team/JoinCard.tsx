import { useState, type CSSProperties, type ReactNode } from "react";
import type { AcceptInviteResult, InviteLanding } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { parseEmailInput } from "./invite-model.js";

/**
 * Frames L8.3 Accept invite · new user (3186:134386), L8.4 existing user
 * (3186:134455) and L8.5 Invite expired or revoked (3186:134500). A dead
 * invite never shows an error page: it explains and offers Request a new invite.
 */

export type JoinView =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "dead"; reason: "expired" | "invalid"; organizationName?: string }
  | { kind: "signed_out"; landing: Extract<InviteLanding, { state: "valid" }> }
  | { kind: "confirm"; landing: Extract<InviteLanding, { state: "valid" }>; account: { name: string; email?: string } }
  | { kind: "result"; result: AcceptInviteResult; organizationName: string };

export function deriveJoinView(input: {
  landing: InviteLanding | "loading" | "unavailable";
  signedIn: boolean | null;
  account?: { name: string; email?: string } | null;
  result?: AcceptInviteResult | null;
}): JoinView {
  if (input.landing === "loading" || input.signedIn === null) return { kind: "loading" };
  if (input.landing === "unavailable") return { kind: "unavailable" };
  if (input.landing.state === "expired") return { kind: "dead", reason: "expired", organizationName: input.landing.organizationName };
  if (input.landing.state === "invalid") return { kind: "dead", reason: "invalid" };
  if (input.result) return { kind: "result", result: input.result, organizationName: input.landing.organizationName };
  if (!input.signedIn || !input.account) return { kind: "signed_out", landing: input.landing };
  return { kind: "confirm", landing: input.landing, account: input.account };
}

const card: CSSProperties = {
  width: "min(400px, calc(100vw - 32px))",
  padding: 24,
  border: "1px solid var(--matrix-border)",
  borderRadius: "var(--matrix-radius-lg, 12px)",
  background: "var(--matrix-card, var(--matrix-bg))",
  color: "var(--matrix-fg)",
  fontFamily: "var(--matrix-font-sans)",
};
const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 13, margin: 0 };

function roleWords(landing: Extract<InviteLanding, { state: "valid" }>): string {
  const role = landing.role === "org:admin" ? "an Admin" : "a Member";
  return landing.inviterName ? `${landing.inviterName} invited you as ${role}.` : `You're invited as ${role}.`;
}

function Shell({ children }: { children: ReactNode }) {
  return <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--matrix-bg)" }}><div style={card}>{children}</div></div>;
}

function WhatChanges({ organizationName }: { organizationName: string }) {
  return (
    <div style={{ marginTop: 16 }}>
      <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 6 }}>What changes</div>
      <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4, fontSize: 13 }}>
        <li>{organizationName} appears in your org switcher</li>
        <li>You see {organizationName} apps, rabbits and the team board</li>
        <li>Your personal computers, chats and brain stay private</li>
      </ul>
    </div>
  );
}

function RequestNewInvite({ onRequest }: { onRequest(email: string): Promise<void> }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const valid = parseEmailInput(email).valid.length === 1;
  if (sent) return <p role="status" style={{ ...muted, marginTop: 12 }}>If that invite is real, its admins have been told. They can send you a new one.</p>;
  return (
    <form style={{ display: "flex", gap: 8, marginTop: 16 }} onSubmit={(event) => {
      event.preventDefault();
      if (!valid) return;
      setBusy(true);
      void onRequest(email.trim()).finally(() => {
        setBusy(false);
        setSent(true);
      });
    }}>
      <input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" aria-label="Your email"
        style={{ flex: 1, padding: "6px 10px", border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)", background: "transparent", color: "inherit", fontSize: 13 }} />
      <Button size="sm" type="submit" disabled={!valid || busy}>Request a new invite</Button>
    </form>
  );
}

const RESULT_COPY: Record<AcceptInviteResult["status"], (organizationName: string) => { title: string; body: string }> = {
  joined: (org) => ({ title: `Welcome to ${org}`, body: "Opening your team…" }),
  awaiting_approval: (org) => ({ title: "Waiting for approval", body: `An admin of ${org} needs to approve this link. You'll get access as soon as they do.` }),
  pending: (org) => ({ title: "Almost there", body: `We're adding you to ${org}. This can take a minute.` }),
  failed: () => ({ title: "Couldn't add you", body: "Something went wrong on our side. Try again." }),
  email_mismatch: () => ({ title: "This invite is for a different email", body: "Sign in with the email address the invite was sent to, or ask for a new invite." }),
  invalid: () => ({ title: "This invite is no longer valid", body: "It may have been used up or revoked." }),
};

export interface JoinCardProps {
  view: JoinView;
  onSignUp(): void;
  onSignIn(): void;
  busy?: boolean;
  onAccept(): void;
  onDecline(): void;
  onSwitchAccount?(): void;
  onRetry(): void;
  onRequestNew(email: string): Promise<void>;
}

export function JoinCard({ view, onSignUp, onSignIn, busy, onAccept, onDecline, onSwitchAccount, onRetry, onRequestNew }: JoinCardProps) {
  switch (view.kind) {
    case "loading":
      return <Shell><p role="status" style={muted}>Loading invite…</p></Shell>;
    case "unavailable":
      return <Shell><h1 style={{ fontSize: 18, margin: "0 0 6px" }}>Invites are unavailable</h1><p style={muted}>Try again in a little while.</p></Shell>;
    case "dead":
      return (
        <Shell>
          <h1 style={{ fontSize: 18, margin: "0 0 6px" }}>{view.reason === "expired" ? "This invite has expired" : "This invite is no longer valid"}</h1>
          <p style={muted}>{view.reason === "expired" && view.organizationName ? `Ask someone at ${view.organizationName} for a new one, or request it here.` : "Ask the person who invited you for a new one, or request it here."}</p>
          <RequestNewInvite onRequest={onRequestNew} />
        </Shell>
      );
    case "signed_out":
      return (
        <Shell>
          <h1 style={{ fontSize: 18, margin: "0 0 6px" }}>Join {view.landing.organizationName}</h1>
          <p style={muted}>{roleWords(view.landing)}{view.landing.maskedEmail ? ` Sign up with ${view.landing.maskedEmail}.` : ""}</p>
          <p style={{ ...muted, marginTop: 12 }}>You can connect your own computers later. They stay private to you.</p>
          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <Button style={{ flex: 1 }} onClick={onSignUp}>Create account and join</Button>
            <Button variant="secondary" onClick={onSignIn}>Sign in</Button>
          </div>
        </Shell>
      );
    case "confirm":
      return (
        <Shell>
          <h1 style={{ fontSize: 18, margin: "0 0 6px" }}>Join {view.landing.organizationName}?</h1>
          <p style={muted}>{roleWords(view.landing)}{view.landing.requiresApproval ? " An admin approves link joins." : ""}</p>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 14, padding: 10, border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13 }}>{view.account.name}</div>
              <div style={{ ...muted, fontSize: 12 }}>{view.account.email ? `${view.account.email} · ` : ""}signed in</div>
            </div>
            {onSwitchAccount ? <Button size="sm" variant="ghost" onClick={onSwitchAccount}>Switch</Button> : null}
          </div>
          <WhatChanges organizationName={view.landing.organizationName} />
          <div style={{ display: "flex", gap: 8, marginTop: 18 }}>
            <Button variant="secondary" style={{ flex: 1 }} onClick={onDecline}>Not now</Button>
            <Button style={{ flex: 1 }} onClick={onAccept} disabled={busy}>Join {view.landing.organizationName}</Button>
          </div>
        </Shell>
      );
    case "result": {
      const copy = RESULT_COPY[view.result.status](view.organizationName);
      const retry = view.result.status === "failed" || view.result.status === "pending";
      return (
        <Shell>
          <h1 style={{ fontSize: 18, margin: "0 0 6px" }}>{copy.title}</h1>
          <p role="status" style={muted}>{copy.body}</p>
          {retry ? <div style={{ marginTop: 16 }}><Button onClick={onRetry} disabled={busy}>Try again</Button></div> : null}
          {view.result.status === "invalid" ? <RequestNewInvite onRequest={onRequestNew} /> : null}
        </Shell>
      );
    }
    default: {
      const exhaustive: never = view;
      return exhaustive;
    }
  }
}
