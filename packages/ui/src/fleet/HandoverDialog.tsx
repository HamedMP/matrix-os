import { useEffect, useState, type CSSProperties } from "react";
import type { Handover, HandoverPreview } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { DialogFooter } from "../DialogFooter.js";
import { DialogTitle } from "../DialogTitle.js";
import { Input } from "../Input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { Switch } from "../studio/primitives/Switch.js";
import { TeamClientError, type TeamClient } from "../team/team-client.js";
import { canSubmitHandover, handoverChecklist, handoverProgress } from "./handover-model.js";

/**
 * Frame 23.7 Hand over (3123:72440), spec 2789 R-47. Typed confirmation is the one destructive
 * confirmation that cannot use Undo. A retry reuses this dialog's idempotency key, so it resumes
 * the same handover instead of starting another.
 */

const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 12 };
const row: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 };

function errorCopy(error: unknown): string {
  if (error instanceof TeamClientError && error.safeMessage) return error.safeMessage;
  if (error instanceof TeamClientError && error.kind === "forbidden") return "You can't hand over this organization.";
  return "Couldn't hand over · Retry";
}

function usePreview(client: TeamClient, organizationId: string) {
  const [preview, setPreview] = useState<HandoverPreview | "loading" | "failed">("loading");
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- one platform read when the dialog opens; a stale response is dropped.
  useEffect(() => {
    let active = true;
    client.fleet.handover.preview(organizationId).then((next) => { if (active) setPreview(next); }, (error: unknown) => {
      console.warn("[fleet] handover preview unavailable", error instanceof Error ? error.name : "UnknownError");
      if (active) setPreview("failed");
    });
    return () => { active = false; };
  }, [client, organizationId]);
  return preview;
}

function HandoverForm({ preview, toActorId, onOwner, keepReadonly, onKeepReadonly, confirmName, onConfirmName }: {
  preview: HandoverPreview;
  toActorId: string | null;
  onOwner: (actorId: string) => void;
  keepReadonly: boolean;
  onKeepReadonly: (keep: boolean) => void;
  confirmName: string;
  onConfirmName: (name: string) => void;
}) {
  return (
    <>
      {preview.blockedReason ? <p role="alert" style={{ fontSize: 13 }}>{preview.blockedReason}</p> : null}
      <div style={row}>
        <span style={{ fontSize: 13 }}>New owner</span>
        <Select value={toActorId ?? ""} onValueChange={onOwner} disabled={preview.candidates.length === 0}>
          <SelectTrigger aria-label="New owner"><SelectValue placeholder="Choose an admin" /></SelectTrigger>
          <SelectContent>
            {preview.candidates.map((candidate) => <SelectItem key={candidate.actorId} value={candidate.actorId}>{`${candidate.name} · Admin`}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4, fontSize: 13 }}>
        {handoverChecklist(preview).map((line) => <li key={line}>{line}</li>)}
      </ul>
      <div style={row}>
        <span style={{ fontSize: 13 }}>Keep read-only access for 30 days</span>
        <Switch checked={keepReadonly} onCheckedChange={onKeepReadonly} label="Keep read-only access for 30 days" />
      </div>
      <Input label="Type the org name to confirm" value={confirmName} onChange={(event) => onConfirmName(event.target.value)} autoComplete="off" spellCheck={false} />
    </>
  );
}

function HandoverProgress({ handover }: { handover: Handover }) {
  return (
    <ul aria-label="Handover progress" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4, fontSize: 13 }}>
      {handoverProgress(handover).map((step) => <li key={step.step} data-state={step.state}>{step.label}</li>)}
    </ul>
  );
}

function HandoverFooter({ completed, busy, ready, retry, onClose, onSubmit }: {
  completed: boolean;
  busy: boolean;
  ready: boolean;
  retry: boolean;
  onClose: () => void;
  onSubmit: () => void;
}) {
  if (completed) return <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>;
  return (
    <DialogFooter>
      <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
      <Button variant="destructive" disabled={busy || !ready} onClick={onSubmit}>{retry ? "Retry" : "Hand over and leave"}</Button>
    </DialogFooter>
  );
}

/** Mount only while open (the parent keys it), so each opening gets a fresh idempotency key and form. */
export function HandoverDialog({ client, organizationId, onClose, onDone }: {
  client: TeamClient;
  organizationId: string;
  onClose: () => void;
  onDone?: (handover: Handover) => void;
}) {
  const loaded = usePreview(client, organizationId);
  const preview = loaded === "loading" || loaded === "failed" ? null : loaded;
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [toActorId, setToActorId] = useState<string | null>(null);
  const [keepReadonly, setKeepReadonly] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [handover, setHandover] = useState<Handover | null>(null);

  const submit = () => {
    if (!toActorId) return;
    setBusy(true);
    setError(null);
    client.fleet.handover.start(organizationId, { toActorId, keepReadonly, confirmName, idempotencyKey }).then((next) => {
      setHandover(next);
      if (next.state === "completed") onDone?.(next);
    }, (failure: unknown) => {
      console.warn("[fleet] handover failed", failure instanceof Error ? failure.name : "UnknownError");
      setError(errorCopy(failure));
    }).then(() => setBusy(false), () => setBusy(false));
  };
  const ready = Boolean(handover) || (preview !== null && canSubmitHandover({ preview, toActorId, confirmName }));
  const title = preview ? `Hand over ${preview.organizationName}` : "Hand over";

  return (
    <Dialog open onClose={busy ? () => undefined : onClose} tone="studio" aria-label={title} style={{ width: "min(520px, calc(100vw - 32px))", padding: 20, display: "grid", gap: 12 }}>
      <div>
        <DialogTitle>{title}</DialogTitle>
        <p style={{ ...muted, margin: "2px 0 0" }}>Transfer everything you set up to the customer and leave the org.</p>
      </div>
      {loaded === "loading" ? <p role="status" style={muted}>Loading…</p> : null}
      {loaded === "failed" ? <p role="alert">Couldn't load the handover for this organization.</p> : null}
      {preview && handover ? <HandoverProgress handover={handover} /> : null}
      {preview && !handover ? (
        <HandoverForm preview={preview} toActorId={toActorId} onOwner={setToActorId} keepReadonly={keepReadonly} onKeepReadonly={setKeepReadonly}
          confirmName={confirmName} onConfirmName={setConfirmName} />
      ) : null}
      {error ? <p role="alert" style={{ fontSize: 13, color: "var(--matrix-destructive)" }}>{error}</p> : null}
      <HandoverFooter completed={handover?.state === "completed"} busy={busy} ready={ready} retry={Boolean(handover || error)} onClose={onClose} onSubmit={submit} />
    </Dialog>
  );
}
