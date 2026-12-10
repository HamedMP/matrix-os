import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { WHATSAPP_REGION_NOTE, type RabbitChannel, type RabbitConnectionStatus, type RabbitLinkStart } from "@matrix-os/contracts";
import { MessagingRequestError, type MessagingClient } from "./messaging-client.js";
import { Button } from "../Button.js";
import { Input } from "../Input.js";

/**
 * Spec 2795 C1, Figma 41.1 right (WhatsApp group 3140:86650): phone number, one-time link code
 * with Copy code and Open WhatsApp, and unlink with a 5 s undo. The user sends the code first;
 * the countdown shows "Expired" 5 s before the server does (coyote time, never late acceptance).
 */
export const UNLINK_UNDO_MS = 5_000;
const EXPIRY_LEAD_MS = 5_000;
export const panelRow: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "12px 14px" };
export const panelMuted: CSSProperties = { fontSize: 12, color: "var(--matrix-muted-fg, var(--muted-foreground))", margin: "2px 0 0" };
export const panelBox: CSSProperties = { border: "1px solid var(--matrix-border, var(--border))", borderRadius: 12, overflow: "hidden" };

export function remainingLabel(expiresAt: string, now: number): string | null {
  const left = new Date(expiresAt).getTime() - EXPIRY_LEAD_MS - now;
  if (left <= 0) return null;
  const minutes = Math.ceil(left / 60_000);
  return minutes <= 1 ? "Expires in under a minute" : `Expires in ${minutes} minutes`;
}

function linkError(error: unknown): string {
  if (error instanceof MessagingRequestError) {
    if (error.status === 403) return "This number can't use WhatsApp with Matrix. WhatsApp is available for EU and EEA numbers; use Telegram instead.";
    if (error.status === 409) return "This number or your account is already linked.";
    if (error.status === 422) return "Enter a full phone number with the country code, like +49 151 1234 5678.";
    if (error.status === 429) return "Too many link codes right now. Try again in a few minutes.";
  }
  return "Couldn't start linking. Try again.";
}

export const panelDivider: CSSProperties = { ...panelRow, borderTop: "1px solid var(--matrix-border, var(--border))" };
const alertStyle: CSSProperties = { ...panelMuted, padding: "0 14px 12px", color: "var(--matrix-danger-fg, #b42318)" };

/** Unlink waits 5 s for Undo before the request; the row changes only after the server confirms. */
export function useLinkedApprovalRefresh(linked: boolean, refresh: () => Promise<void>) {
  useEffect(() => {
    if (!linked) return;
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    const timer = setInterval(visible, 60_000);
    document.addEventListener("visibilitychange", visible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [linked, refresh]);
}

export function LinkedRow({ channel, label, maskedHandle, approvalNoticeUndelivered, connectionId, client, onConnectionChanged }: {
  channel: RabbitChannel; label: string; approvalNoticeUndelivered?: boolean | null; maskedHandle: string | null; connectionId: string | null;
  client: MessagingClient; onConnectionChanged: () => void;
}) {
  const [phase, setPhase] = useState<"idle" | "undo" | "sending">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; connectionId: string } | null>(null);
  const mounted = useRef(true);
  // Closing the panel during the undo window still unlinks: the request was made, only the undo chance ends.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (!pending.current) return;
      const request = pending.current;
      clearTimeout(request.timer); pending.current = null;
      void client.rabbit.unlink(channel, request.connectionId)
        .catch((error: unknown) => console.warn("[messaging] unlink failed", error instanceof Error ? error.name : "UnknownError"));
    };
  }, [client, channel]);
  const unlink = () => {
    if (!connectionId || pending.current || phase !== "idle") return;
    setPhase("undo"); setErrorMessage(null);
    const timer = setTimeout(async () => {
      pending.current = null;
      setPhase("sending");
      try { await client.rabbit.unlink(channel, connectionId); if (mounted.current) onConnectionChanged(); }
      catch (error: unknown) {
        console.warn("[messaging] unlink failed", error instanceof Error ? error.name : "UnknownError");
        if (mounted.current) {
          if (error instanceof MessagingRequestError && error.status === 409) {
            setErrorMessage("This connection changed. Review it before unlinking.");
            onConnectionChanged();
          } else setErrorMessage("Couldn't unlink. Try again.");
        }
      }
      finally { if (mounted.current) setPhase("idle"); }
    }, UNLINK_UNDO_MS);
    pending.current = { timer, connectionId };
  };
  const undo = () => {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = null;
    setPhase("idle");
  };
  return (
    <>
      <div style={panelRow}>
        <div>
          <p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>{label}</p>
          <p style={panelMuted}>{maskedHandle ?? "Linked"}</p>
          {approvalNoticeUndelivered === null && <p role="status" style={panelMuted}>Approval delivery status is unavailable.</p>}
          {approvalNoticeUndelivered && <p role="status" style={panelMuted}>The approval notice could not be delivered. Open your Matrix Chat to review the request.</p>}
        </div>
        {phase === "undo" ? (
          <span style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12 }}>
            Unlinking… <Button size="sm" variant="secondary" type="button" onClick={undo}>Undo</Button>
          </span>
        ) : <Button size="sm" variant="secondary" type="button" onClick={unlink} disabled={!connectionId || phase === "sending"}>
          {phase === "sending" ? "Unlinking…" : "Unlink"}
        </Button>}
      </div>
      {errorMessage ? <p role="alert" style={alertStyle}>{errorMessage}</p> : null}
    </>
  );
}

function LinkForm({ client, hasCode, onStarted }: { client: MessagingClient; hasCode: boolean; onStarted: (link: RabbitLinkStart) => void }) {
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setBusy(true); setError(null);
    try { onStarted(await client.rabbit.link("whatsapp", { phone })); }
    catch (startError: unknown) { setError(linkError(startError)); }
    finally { setBusy(false); }
  };
  return (
    <>
      <form style={panelRow} onSubmit={(event) => { event.preventDefault(); void start(); }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1, fontSize: 13, fontWeight: 500 }}>
          Phone number
          <Input type="tel" inputMode="tel" autoComplete="tel" placeholder="+49 151 1234 5678" value={phone} maxLength={24}
            onChange={(event) => setPhone(event.target.value)} style={{ fontSize: 13, padding: "6px 8px" }} />
        </label>
        <Button size="sm" variant="secondary" type="submit" disabled={busy || phone.trim().length < 7}>{hasCode ? "New code" : "Get code"}</Button>
      </form>
      {error ? <p role="alert" style={alertStyle}>{error}</p> : null}
    </>
  );
}

function CodeRow({ code, remaining, onOpen }: { code: RabbitLinkStart; remaining: string | null; onOpen?: (url: string) => void }) {
  if (!remaining) return <div style={panelDivider}><p style={{ margin: 0, fontSize: 13 }}>This code expired. Get a new code.</p></div>;
  const deepLink = code.deepLink;
  return (
    <div style={panelDivider}>
      <div>
        <p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>Link code</p>
        <p style={panelMuted}>{`Send ${code.code} to the Matrix WhatsApp number. ${remaining}.`}</p>
      </div>
      <span style={{ display: "flex", gap: 8 }}>
        <Button size="sm" variant="secondary" type="button" onClick={() => { void navigator.clipboard?.writeText(code.code); }}>Copy code</Button>
        {deepLink && onOpen ? <Button size="sm" variant="secondary" type="button" onClick={() => onOpen(deepLink)}>Open WhatsApp</Button> : null}
        {deepLink && !onOpen ? <a href={deepLink} target="_blank" rel="noreferrer noopener">Open WhatsApp</a> : null}
      </span>
    </div>
  );
}

export function RabbitChannelPanel({ client, onOpen }: { client: MessagingClient; onOpen?: (url: string) => void }) {
  const [status, setStatus] = useState<RabbitConnectionStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [link, setLink] = useState<RabbitLinkStart | null>(null);
  const [clock, setClock] = useState(() => Date.now());

  const latestRead = useRef(0);
  const refresh = useCallback(async () => {
    const revision = ++latestRead.current;
    try {
      const next = await client.rabbit.status("whatsapp", "approval-delivery");
      if (latestRead.current !== revision) return;
      setStatus(next); setFailed(false);
      if (next.state === "linked") setLink(null);
    } catch (refreshError: unknown) {
      if (latestRead.current !== revision) return;
      console.warn("[messaging] WhatsApp status unavailable", refreshError instanceof Error ? refreshError.name : "UnknownError");
      setFailed(true);
    }
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);
  useLinkedApprovalRefresh(status?.state === "linked", refresh);
  const waiting = link !== null || status?.state === "linking";
  useEffect(() => {
    if (!waiting) return;
    // Tick the countdown and poll for the user's first message while a code is live.
    const tick = setInterval(() => setClock(Date.now()), 1_000);
    const poll = setInterval(() => { void refresh(); }, 5_000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [waiting, refresh]);

  if (failed) {
    return (
      <div style={{ ...panelBox, padding: 14 }} role="alert">
        <p style={{ margin: 0, fontSize: 13 }}>WhatsApp status is unavailable right now.</p>
        <Button size="sm" variant="secondary" type="button" onClick={() => void refresh()} style={{ marginTop: 8 }}>Try again</Button>
      </div>
    );
  }
  if (!status) return <div style={{ ...panelBox, height: 96 }} aria-busy="true" aria-label="WhatsApp" />;
  if (status.state === "linked") {
    return <div style={panelBox} aria-label="WhatsApp"><LinkedRow channel="whatsapp" label="Phone number" approvalNoticeUndelivered={status.approvalNoticeUndelivered} maskedHandle={status.maskedHandle}
      connectionId={status.connectionId ?? null} client={client} onConnectionChanged={() => void refresh()} /></div>;
  }
  const pendingRemaining = status.expiresAt ? remainingLabel(status.expiresAt, clock) : null;
  return (
    <div style={panelBox} aria-label="WhatsApp">
      <LinkForm client={client} hasCode={link !== null} onStarted={(started) => { setLink(started); void refresh(); }} />
      {link ? <CodeRow code={link} remaining={remainingLabel(link.expiresAt, clock)} onOpen={onOpen} /> : null}
      {!link && status.state === "linking" && pendingRemaining ? (
        <div style={panelDivider}>
          <p style={panelMuted}>{`A code for ${status.maskedHandle ?? "your number"} is waiting. ${pendingRemaining}. Get a new code to see it again.`}</p>
        </div>
      ) : null}
      <p style={{ ...panelMuted, padding: "0 14px 12px" }}>{WHATSAPP_REGION_NOTE}</p>
    </div>
  );
}
