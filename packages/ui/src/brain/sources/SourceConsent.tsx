import { useState } from "react";
import type { BrainSource, BrainSourceKind, BrainSourceScopes } from "@matrix-os/contracts/brain";
import { Switch } from "../../studio/primitives/Switch.js";
import { Button } from "../../Button.js";
import "../../brain-onboarding/source-stages.css";

export const SOURCE_NAMES = { gmail: "Gmail", calendar: "Calendar" } satisfies Record<BrainSourceKind, string>;
export const GMAIL_SCOPES = [
  { key: "headers", label: "Senders, subjects and dates (12 months)" },
  { key: "receiptBodies", label: "Receipts and renewals, to find subscriptions" },
  { key: "frequentContactBodies", label: "Mail from people you write to often" },
] as const;

/** Callers key this form by source and revision so stale choices never carry into another account. */
export function SourceConsent({ source, busy, onAllow, onCancel }: {
  source: BrainSource;
  busy: boolean;
  onAllow(scopes: BrainSourceScopes): void;
  onCancel(): void;
}) {
  const [scopes, setScopes] = useState<BrainSourceScopes>(() => source.scopes ?? (source.kind === "gmail"
    ? { kind: "gmail", headers: true, receiptBodies: false, frequentContactBodies: false }
    : { kind: "calendar", events: true }));
  const enabled = scopes.kind === "gmail" ? scopes.headers || scopes.receiptBodies || scopes.frequentContactBodies : scopes.events;
  const name = SOURCE_NAMES[source.kind];
  return <section className="her-source-card" aria-label={name + " access"}>
    <header><span aria-hidden="true" className={"her-source-icon is-" + source.kind} /><h2>{name}</h2></header>
    <h3>What I’ll read</h3>
    {scopes.kind === "gmail" ? GMAIL_SCOPES.map(({ key, label }) =>
      <div className="her-scope" key={key}><span>{label}</span>
        <Switch label={label} disabled={busy} checked={scopes[key]} onCheckedChange={value => setScopes({ ...scopes, [key]: value })} /></div>
    ) : <div className="her-scope"><span>Events on your primary calendar</span>
      <Switch label="Events on your primary calendar" disabled={busy} checked={scopes.events} onCheckedChange={events => setScopes({ ...scopes, events })} /></div>}
    <h3>What I won’t do</h3>
    <ul className="her-source-limits">
      <li>{source.kind === "gmail" ? "Send, delete or label mail" : "Create, change or remove events"}</li>
      <li>{source.kind === "gmail" ? "Keep attachments" : "Invite anyone to an event"}</li>
      <li>Send source content to a model during onboarding</li>
    </ul>
    <p className="her-source-trust">Processed locally · forget anytime.</p>
    <footer><Button tone="studio" variant="primary" disabled={busy || !enabled} onClick={() => onAllow(scopes)}>Allow reading</Button>
      <Button tone="studio" variant="ghost" disabled={busy} onClick={onCancel}>Not now</Button></footer>
  </section>;
}
