import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { RabbitConnectionStatus, SlackWorkspaceSummary } from "@matrix-os/contracts";
import { MessagingRequestError, type MessagingClient } from "./messaging-client.js";
import { RabbitChannelPanel } from "./RabbitChannelPanel.js";
import { TelegramChannelPanel } from "./TelegramChannelPanel.js";
import { RabbitPreferencesPanel } from "./RabbitPreferencesPanel.js";
import { SlackWorkspacePanel } from "./slack/SlackWorkspacePanel.js";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { MessageCircle, Slack } from "lucide-react";

/**
 * Spec 2795 R-U1, Figma 3g.3 (3048:11353, updated 2026-12-08): one row per channel with a state
 * badge, a one-line description and one action; details open one click away. Each row loads on
 * its own, so one failing channel never blanks the page. Status older than 5 minutes reads stale.
 */
export const STALE_AFTER_MS = 5 * 60_000;
type Row<T> = { state: "loading" } | { state: "error" } | { state: "off" } | { state: "ready"; value: T; checkedAt: number };
type Open = "telegram" | "whatsapp" | "slack" | null;

const box: CSSProperties = { border: "1px solid var(--matrix-border, var(--border))", borderRadius: 12, overflow: "hidden", marginBottom: 24 };
const rowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: 12, padding: "12px 14px" };
const muted: CSSProperties = { fontSize: 12, color: "var(--matrix-muted-fg, var(--muted-foreground))", margin: "2px 0 0" };

function useRow<T>(load: () => Promise<T>): [Row<T>, () => void] {
  const [row, setRow] = useState<Row<T>>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setRow({ state: "loading" });
    load().then((value) => { if (live) setRow({ state: "ready", value, checkedAt: Date.now() }); }, (error: unknown) => {
      if (live) setRow(error instanceof MessagingRequestError && error.status === 503 ? { state: "off" } : { state: "error" });
    });
    // A row that unmounts or reloads ignores the older answer.
    return () => { live = false; };
  }, [load, attempt]);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);
  return [row, refresh];
}

function ChannelRow({ name, detail, badge, action, divider, stale, icon }: { name: string; detail: string; badge?: string; action?: ReactNode; divider: boolean; stale?: boolean; icon?: ReactNode }) {
  return (
    <div style={{ ...rowStyle, borderTop: divider ? "1px solid var(--matrix-border, var(--border))" : undefined }}>
      {icon ? <span className="mx-connect__mark" aria-hidden="true">{icon}</span> : null}
      <div style={{ flex: 1, minWidth: 0 }}>
        <p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>{name}</p>
        <p style={muted}>{detail}{stale ? " · stale" : ""}</p>
      </div>
      {badge ? <Pill tone="done">{badge}</Pill> : null}
      {action}
    </div>
  );
}

export function whatsAppRowDetail(row: Row<RabbitConnectionStatus>): { detail: string; badge?: string; action: "connect" | "manage" | "retry" | null } {
  if (row.state === "loading") return { detail: "Checking…", action: null };
  if (row.state === "off") return { detail: "Not available yet", action: null };
  if (row.state === "error") return { detail: "Status unavailable", action: "retry" };
  if (row.value.state === "linked") return { detail: `Linked to ${row.value.maskedHandle ?? "your number"}`, badge: "Connected", action: "manage" };
  if (row.value.state === "linking") return { detail: "Waiting for your code on WhatsApp", action: "manage" };
  if (row.value.state === "unavailable") return { detail: "Not available yet", action: null };
  return { detail: "Link your number with a one-time code", action: "connect" };
}

export function telegramRowDetail(row: Row<RabbitConnectionStatus>): { detail: string; badge?: string; action: "connect" | "manage" | "retry" | null } {
  if (row.state === "loading") return { detail: "Checking…", action: null };
  if (row.state === "off") return { detail: "Not available yet", action: null };
  if (row.state === "error") return { detail: "Status unavailable", action: "retry" };
  if (row.value.state === "linked") return { detail: `Connected as ${row.value.maskedHandle ?? "your account"}`, badge: "Connected", action: "manage" };
  if (row.value.state === "confirm") return { detail: `Confirm ${row.value.maskedHandle ?? "the account"} to finish linking`, action: "manage" };
  if (row.value.state === "linking") return { detail: "Waiting for you to press Start in Telegram", action: "manage" };
  if (row.value.state === "unavailable") return { detail: "Not available yet", action: null };
  // The bot handle is per deployment, so it appears only in the link the server returns.
  return { detail: "Talk to Matrix on Telegram, from anywhere", action: "connect" };
}

export function slackRowDetail(row: Row<SlackWorkspaceSummary[]>): { detail: string; badge?: string; action: "manage" | "retry" | null } {
  if (row.state === "loading") return { detail: "Checking…", action: null };
  if (row.state === "off") return { detail: "Not available yet", action: null };
  if (row.state === "error") return { detail: "Status unavailable", action: "retry" };
  const count = row.value.length;
  if (count === 0) return { detail: "Not installed for your organization", action: "manage" };
  return { detail: count === 1 ? "Connected to one workspace" : `Connected to ${count} workspaces`, badge: "Connected", action: "manage" };
}

export function MessagingOverviewList({ client, computerName, onOpen }: { client: MessagingClient; computerName?: string | null; onOpen?: (url: string) => void }) {
  const loadTelegram = useCallback(() => client.rabbit.status("telegram"), [client]);
  const loadWhatsApp = useCallback(() => client.rabbit.status("whatsapp"), [client]);
  const [telegram, refreshTelegram] = useRow(loadTelegram);
  const loadSlack = useCallback(() => client.slack.workspaces(), [client]);
  const [whatsapp, refreshWhatsApp] = useRow(loadWhatsApp);
  const [slack, refreshSlack] = useRow(loadSlack);
  const [open, setOpen] = useState<Open>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const stale = (row: Row<unknown>) => row.state === "ready" && now - row.checkedAt > STALE_AFTER_MS;
  const toggle = (next: Exclude<Open, null>) => {
    // Closing a detail panel refreshes its row, so the list reflects what changed inside.
    if (open === next) { setOpen(null); ({ telegram: refreshTelegram, whatsapp: refreshWhatsApp, slack: refreshSlack })[next](); return; }
    setOpen(next);
  };
  const action = (kind: "connect" | "manage" | "retry" | null, target: Exclude<Open, null>, retry: () => void, label: string) => {
    if (kind === "retry") return <Button tone="studio" size="sm" variant="ghost" type="button" onClick={retry}>Retry</Button>;
    if (!kind) return null;
    // Figma 3g.3: Connect is an outline button, Manage a quiet one beside the Connected badge.
    return <Button tone="studio" size="sm" variant={kind === "connect" ? "outline" : "ghost"} type="button" aria-expanded={open === target} aria-label={`${kind === "connect" ? "Connect" : "Manage"} ${label}`}
      onClick={() => toggle(target)}>{kind === "connect" ? "Connect" : "Manage"}</Button>;
  };
  const tg = telegramRowDetail(telegram);
  const wa = whatsAppRowDetail(whatsapp);
  const sl = slackRowDetail(slack);
  return (
    <section aria-labelledby="messaging-channels-title">
      <h3 id="messaging-channels-title" style={{ fontSize: 15, fontWeight: 600, margin: 0 }}>Channels</h3>
      <p style={{ ...muted, marginBottom: 12 }}>{`Talk to Matrix from other apps. Messages run on ${computerName ?? "your main computer"}.`}</p>
      <div style={box}>
        <ChannelRow name="Telegram" icon={<MessageCircle size={16} strokeWidth={1.75} />} detail={tg.detail} badge={tg.badge} divider={false} stale={stale(telegram)}
          action={action(tg.action, "telegram", refreshTelegram, "Telegram")} />
        {open === "telegram" ? <div style={{ padding: "0 14px 14px" }}><TelegramChannelPanel client={client} onOpen={onOpen} /></div> : null}
        <ChannelRow name="WhatsApp" icon={<MessageCircle size={16} strokeWidth={1.75} />} detail={wa.detail} badge={wa.badge} divider stale={stale(whatsapp)}
          action={action(wa.action, "whatsapp", refreshWhatsApp, "WhatsApp")} />
        {open === "whatsapp" ? (
          <div style={{ padding: "0 14px 14px" }}>
            <RabbitChannelPanel client={client} onOpen={onOpen} />
          </div>
        ) : null}
        <ChannelRow name="Slack" icon={<Slack size={16} strokeWidth={1.75} />} detail={sl.detail} badge={sl.badge} divider stale={stale(slack)}
          action={action(sl.action, "slack", refreshSlack, "Slack")} />
        {open === "slack" ? <div style={{ padding: "0 14px 14px" }}><SlackWorkspacePanel client={client} /></div> : null}
        <ChannelRow name="Your chat apps" detail="Read and reply to your own chats in Matrix. Invite-only for now." divider />
      </div>
      <h3 style={{ fontSize: 15, fontWeight: 600, margin: "0 0 8px" }}>Who can message Matrix</h3>
      <div style={box}>
        <ChannelRow name="Allowed senders" detail="Only you can message your Matrix from these apps." divider={false} action={<span style={{ fontSize: 13 }}>Only me</span>} />
      </div>
      <RabbitPreferencesPanel client={client} />
    </section>
  );
}
