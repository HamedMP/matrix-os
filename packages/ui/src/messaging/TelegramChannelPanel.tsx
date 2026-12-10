import { useCallback, useEffect, useRef, useState } from "react";
import type { RabbitConnectionStatus, RabbitLinkStart } from "@matrix-os/contracts";
import type { MessagingClient } from "./messaging-client.js";
import { useLinkedApprovalRefresh, LinkedRow, panelBox, panelDivider, panelMuted, panelRow, remainingLabel } from "./RabbitChannelPanel.js";
import { Button } from "../Button.js";

/**
 * Spec 2795 C2 (R-T2, Figma 41.4): "Open Telegram" deep link (10 min), then "Link @handle?" so a
 * leaked link cannot connect a stranger; unlink with the shared 5 s undo.
 */
export function TelegramChannelPanel({ client, onOpen }: { client: MessagingClient; onOpen?: (url: string) => void }) {
  const [status, setStatus] = useState<RabbitConnectionStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [link, setLink] = useState<RabbitLinkStart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(() => Date.now());

  const latestRead = useRef(0);
  const refresh = useCallback(async () => {
    const revision = ++latestRead.current;
    try {
      const next = await client.rabbit.status("telegram", "approval-delivery");
      if (latestRead.current !== revision) return;
      setStatus(next); setFailed(false);
      // The enrollment countdown ends once the link is settled.
      if (next.state === "linked" || next.state === "unavailable") setLink(null);
    }
    catch (refreshError: unknown) {
      if (latestRead.current !== revision) return;
      console.warn("[messaging] Telegram status unavailable", refreshError instanceof Error ? refreshError.name : "UnknownError");
      setFailed(true);
    }
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);
  useLinkedApprovalRefresh(status?.state === "linked", refresh);
  const waiting = link !== null || status?.state === "linking";
  useEffect(() => {
    if (!waiting) return;
    const tick = setInterval(() => setClock(Date.now()), 1_000);
    const poll = setInterval(() => { void refresh(); }, 4_000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [waiting, refresh]);

  const act = async (run: () => Promise<void>, failure: string) => {
    setBusy(true); setError(null);
    try { await run(); await refresh(); }
    catch (actionError: unknown) {
      console.warn("[messaging] Telegram action failed", actionError instanceof Error ? actionError.name : "UnknownError");
      setError(failure);
    } finally { setBusy(false); }
  };

  if (failed) {
    return (
      <div style={{ ...panelBox, padding: 14 }} role="alert">
        <p style={{ margin: 0, fontSize: 13 }}>Telegram status is unavailable right now.</p>
        <Button size="sm" variant="secondary" type="button" onClick={() => void refresh()} style={{ marginTop: 8 }}>Try again</Button>
      </div>
    );
  }
  if (!status) return <div style={{ ...panelBox, height: 72 }} aria-busy="true" aria-label="Telegram" />;
  if (status.state === "linked") {
    return <div style={panelBox} aria-label="Telegram"><LinkedRow channel="telegram" label="Telegram account" approvalNoticeUndelivered={status.approvalNoticeUndelivered} maskedHandle={status.maskedHandle}
      connectionId={status.connectionId ?? null} client={client} onConnectionChanged={() => { setLink(null); void refresh(); }} /></div>;
  }
  if (status.state === "confirm" && status.pendingLinkId) {
    const linkId = status.pendingLinkId;
    return <ConfirmRow handle={status.maskedHandle} busy={busy} error={error}
      onLink={() => void act(() => client.rabbit.confirm("telegram", linkId), "Couldn't link. Get a new link and try again.")}
      onNotMe={() => void act(async () => { setLink(await client.rabbit.link("telegram")); }, "Couldn't cancel. Try again.")} />;
  }
  return <LinkView link={link} remaining={link ? remainingLabel(link.expiresAt, clock) : null} busy={busy} error={error} onOpen={onOpen}
    onGetLink={() => void act(async () => { setLink(await client.rabbit.link("telegram")); }, "Couldn't create a link. Try again.")} />;
}

function ConfirmRow({ handle, busy, error, onLink, onNotMe }: { handle: string | null; busy: boolean; error: string | null; onLink: () => void; onNotMe: () => void }) {
  return (
    <div style={panelBox} aria-label="Telegram">
      <div style={panelRow}>
        <div>
          <p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>{`Link ${handle ?? "this Telegram account"}?`}</p>
          <p style={panelMuted}>Only confirm if this is your own Telegram account.</p>
        </div>
        <span style={{ display: "flex", gap: 8 }}>
          <Button size="sm" variant="secondary" type="button" disabled={busy} onClick={onLink}>Link</Button>
          <Button size="sm" variant="secondary" type="button" disabled={busy} onClick={onNotMe}>Not me</Button>
        </span>
      </div>
      {error ? <p role="alert" style={{ ...panelMuted, padding: "0 14px 12px" }}>{error}</p> : null}
    </div>
  );
}

function LinkView({ link, remaining, busy, error, onOpen, onGetLink }: {
  link: RabbitLinkStart | null; remaining: string | null; busy: boolean; error: string | null; onOpen?: (url: string) => void; onGetLink: () => void;
}) {
  const deepLink = link?.deepLink ?? null;
  return (
    <div style={panelBox} aria-label="Telegram">
      <div style={panelRow}>
        <div>
          <p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>Telegram</p>
          <p style={panelMuted}>{"Talk to Matrix on Telegram, from anywhere. Get link opens this deployment's Matrix bot."}</p>
        </div>
        <Button size="sm" variant="secondary" type="button" disabled={busy} onClick={onGetLink}>{link ? "New link" : "Get link"}</Button>
      </div>
      {link && remaining && deepLink ? (
        <div style={panelDivider}>
          <p style={panelMuted}>{`Open Telegram and press Start. ${remaining}.`}</p>
          {onOpen ? <Button size="sm" variant="secondary" type="button" onClick={() => onOpen(deepLink)}>Open Telegram</Button>
            : <a href={deepLink} target="_blank" rel="noreferrer noopener">Open Telegram</a>}
        </div>
      ) : null}
      {link && !remaining ? <div style={panelDivider}><p style={{ margin: 0, fontSize: 13 }}>This link expired. Get a new link.</p></div> : null}
      {error ? <p role="alert" style={{ ...panelMuted, padding: "0 14px 12px" }}>{error}</p> : null}
    </div>
  );
}
