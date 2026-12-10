import type { RabbitChannel, RabbitConnectionStatus, RabbitLinkStart, SlackWorkspaceSummary } from "@matrix-os/contracts";
import { MessageCircle } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { BrandLogo, Button, ConfirmDialog, Dialog, Field, InfoTip, Input, Pill, Select, SettingsRow, Switch } from "@matrix-os/studio-ui";
import { currentBearer } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { createTeamApi } from "@/features/team/api";
import {
  channelLine, confirmTelegramLink, fetchRabbitStatus, fetchSlackWorkspaces, normalizePhone, slackLine, startRabbitLink, startSlackInstall, unlinkRabbit, unlinkSlack,
  type ChannelView,
} from "../data/messaging";
import { openExternal } from "../data/rest-links";
import { useRemote, type Remote } from "../data/use-remote";
import { Card, Section } from "../parts";
import { IconTile, ListRow } from "./rest-parts";

/** DESIGN FIXTURE (`?fixture=figma`, 3g.3 `3048:11353`). */
const NOW = "2026-12-10T09:00:00.000Z";
const FIGMA_TELEGRAM: RabbitConnectionStatus = { channel: "telegram", state: "linked", maskedHandle: "@matrix_os_bot · 2 chats", pendingLinkId: null, expiresAt: null, region: "everywhere", checkedAt: NOW };
const FIGMA_WHATSAPP: RabbitConnectionStatus = { channel: "whatsapp", state: "not_linked", maskedHandle: null, pendingLinkId: null, expiresAt: null, region: "eea_only", checkedAt: NOW };
const FIGMA_SLACK: SlackWorkspaceSummary[] = [{ teamId: "T0FIXTURE", teamName: null, state: "active", installedAt: NOW, linkedPeople: 1, checkedAt: NOW }];
const SENDERS = [{ value: "me", label: "Only me" }];

let teamApi: ReturnType<typeof createTeamApi> | null = null;
const team = () => (teamApi ??= createTeamApi({ fetch: (...args) => globalThis.fetch(...args), bearer: currentBearer }));

function view(remote: Remote<RabbitConnectionStatus | null>): ChannelView {
  if (remote.status === "loading") return { state: "loading" };
  if (remote.status === "error" && !remote.data) return { state: "error" };
  return remote.data ? { state: "ready", status: remote.data } : { state: "off" };
}

/**
 * 3g.3 Settings · Messaging (`3048:11353`): message Matrix from Telegram, WhatsApp and Slack.
 * Telegram and WhatsApp link to your rabbit (the platform's `/api/messaging/rabbit/*`; you always send
 * first, so only you can reach it); Slack lists your organization's workspaces and installs Matrix into
 * one (admins). "Ask before acting on messages" has no setting yet, so it shows only in the fixture.
 */
export function MessagingPage() {
  const fixture = fixtureActive("figma");
  const telegram = useRemote("messaging:telegram", () => fetchRabbitStatus("telegram"), !fixture);
  const whatsapp = useRemote("messaging:whatsapp", () => fetchRabbitStatus("whatsapp"), !fixture);
  const slack = useRemote("messaging:slack", fetchSlackWorkspaces, !fixture);
  const [busy, setBusy] = useState<string | null>(null);
  const [unlinking, setUnlinking] = useState<{ id: string; title: string; run(): Promise<void> } | null>(null);
  const [phoneOpen, setPhoneOpen] = useState(false);

  const tg: ChannelView = fixture ? { state: "ready", status: FIGMA_TELEGRAM } : view(telegram);
  const wa: ChannelView = fixture ? { state: "ready", status: FIGMA_WHATSAPP } : view(whatsapp);
  const workspaces = fixture ? FIGMA_SLACK : slack.status === "loading" ? undefined : slack.data;

  // While a link waits for the first message (or Telegram's confirm), re-read every 3 s; the code lives 10 min.
  const waiting = [tg, wa].some((entry) => entry.state === "ready" && (entry.status.state === "linking" || entry.status.state === "confirm"));
  const reloadTelegram = telegram.reload;
  const reloadWhatsapp = whatsapp.reload;
  useEffect(() => {
    if (!waiting || fixture) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > 10 * 60_000) { clearInterval(timer); return; }
      if (document.visibilityState === "visible") { void reloadTelegram(); void reloadWhatsapp(); }
    }, 3_000);
    return () => clearInterval(timer);
  }, [waiting, fixture, reloadTelegram, reloadWhatsapp]);

  const act = async (id: string, run: () => Promise<void>, failure: string) => {
    if (fixture) return;
    setBusy(id);
    try {
      await run();
    } catch (error: unknown) {
      console.warn("[settings] messaging action failed", id, error instanceof Error ? error.message : typeof error);
      notify({ id: `messaging-${id}`, tone: "error", title: failure, body: "Try again in a moment." });
    } finally {
      setBusy(null);
    }
  };

  const linkTelegram = () => act("telegram", async () => {
    const started = await startRabbitLink("telegram");
    if (started.deepLink) openExternal(started.deepLink);
    notify({ id: "messaging-telegram", tone: "info", title: "Press Start in Telegram", body: "Then confirm here. The link works for 10 minutes." });
    await telegram.reload();
  }, "Couldn't start the Telegram link");

  const confirmTelegram = (status: RabbitConnectionStatus) => act("telegram", async () => {
    if (!status.pendingLinkId) return;
    await confirmTelegramLink(status.pendingLinkId);
    await telegram.reload();
    notify({ id: "messaging-telegram", tone: "success", title: "Telegram is connected" });
  }, "Couldn't confirm Telegram");

  const connectSlack = () => act("slack", async () => {
    const list = await team().organizations();
    const org = list.organizations[0];
    if (!org) {
      notify({ id: "messaging-slack", tone: "info", title: "Slack needs an organization", body: "Create one in Settings › Organization, then add Slack." });
      return;
    }
    openExternal(await startSlackInstall(org.organizationId));
    notify({ id: "messaging-slack", tone: "info", title: "Finish in Slack", body: "Approve Matrix for your workspace. This page updates when you come back." });
  }, "Couldn't open Slack");

  const rabbitTrail = (channel: RabbitChannel, entry: ChannelView, connect: () => void): ReactNode => {
    // Off / checking / a passing error: the line under the name says it; no control to offer.
    if (entry.state !== "ready") return null;
    const { status } = entry;
    if (status.state === "linked") {
      return <ConnectedTrail onManage={() => setUnlinking({ id: channel, title: channel === "telegram" ? "Telegram" : "WhatsApp", run: async () => { await unlinkRabbit(channel); await (channel === "telegram" ? telegram : whatsapp).reload(); } })} />;
    }
    if (status.state === "confirm") return <Button size="sm" variant="primary" loading={busy === channel} onClick={() => void confirmTelegram(status)}>Confirm</Button>;
    if (status.state === "linking") return <><Pill tone="working">Waiting</Pill><Button size="sm" variant="ghost" disabled={busy !== null} onClick={connect}>New code</Button></>;
    if (status.state === "unavailable") return <Pill tone="neutral">Unavailable</Pill>;
    return <Button size="sm" variant="outline" loading={busy === channel} disabled={busy !== null && busy !== channel} onClick={connect}>Connect</Button>;
  };

  const activeSlack = (workspaces ?? []).filter((workspace) => workspace.state === "active");
  const slackTrail: ReactNode = !workspaces ? null
    : activeSlack.length ? <ConnectedTrail onManage={() => setUnlinking({
      id: "slack", title: "your Slack link",
      run: async () => {
        for (const workspace of activeSlack) await unlinkSlack(workspace.teamId);
        await slack.reload();
      },
    })} />
    : <Button size="sm" variant="outline" loading={busy === "slack"} disabled={busy !== null && busy !== "slack"} onClick={() => void connectSlack()}>Connect</Button>;

  return (
    <>
      <Section title="Channels" description="Message Matrix from other apps.">
        <Card label="Channels">
          <ListRow lead={<IconTile icon={MessageCircle} />} title="Telegram" sub={channelLine("telegram", tg)} trail={rabbitTrail("telegram", tg, () => void linkTelegram())} />
          <ListRow lead={<IconTile icon={MessageCircle} />} title="WhatsApp" sub={channelLine("whatsapp", wa)} trail={rabbitTrail("whatsapp", wa, () => { if (!fixture) setPhoneOpen(true); })} />
          <ListRow
            lead={<span aria-hidden className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border-default bg-surface-sunken"><BrandLogo brand="slack" size={14} /></span>}
            title="Slack"
            sub={fixture ? "Connected to one workspace" : slackLine(workspaces)}
            trail={slackTrail}
            className="border-b-0"
          />
        </Card>
      </Section>
      <Section title="Who can message Matrix" className="mt-7">
        <Card label="Who can message Matrix">
          <SettingsRow
            title="Allowed senders"
            control={fixture
              ? <Select label="Allowed senders" value="me" options={SENDERS} onChange={() => undefined} />
              : <span className="flex items-center gap-2"><Pill tone="neutral">Only me</Pill><InfoTip label="About senders">Only the Telegram account, number or Slack user you link can message your Matrix. You always send first.</InfoTip></span>}
          />
          {fixture ? <SettingsRow title="Ask before acting on messages" description="Confirm message actions in Studio." control={<Switch label="Ask before acting on messages" checked onChange={() => undefined} />} /> : null}
        </Card>
      </Section>
      <WhatsAppDialog open={phoneOpen} onClose={() => setPhoneOpen(false)} onLinked={() => void whatsapp.reload()} />
      <ConfirmDialog
        open={unlinking !== null}
        title={`Disconnect ${unlinking?.title ?? "this channel"}?`}
        description="Messages from it stop reaching Matrix. You can link it again any time."
        confirmLabel="Disconnect"
        onConfirm={() => {
          const target = unlinking;
          setUnlinking(null);
          if (target) void act(target.id, async () => { await target.run(); notify({ tone: "success", title: `${target.title[0]!.toUpperCase()}${target.title.slice(1)} is disconnected` }); }, `Couldn't disconnect ${target.title}`);
        }}
        onCancel={() => setUnlinking(null)}
      />
    </>
  );
}

function ConnectedTrail({ onManage }: { onManage(): void }) {
  return <><Pill tone="done">Connected</Pill><Button size="sm" variant="ghost" onClick={onManage}>Manage</Button></>;
}

/** WhatsApp links with a one-time code you send from your phone (EU and EEA numbers). */
function WhatsAppDialog({ open, onClose, onLinked }: { open: boolean; onClose(): void; onLinked(): void }) {
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [started, setStarted] = useState<RabbitLinkStart | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => { setPhone(""); setError(undefined); setStarted(null); onClose(); };
  const start = async () => {
    const digits = normalizePhone(phone);
    if (!digits) { setError("Enter your number with its country code."); return; }
    setBusy(true);
    try {
      setStarted(await startRabbitLink("whatsapp", digits));
      onLinked();
    } catch (failure: unknown) {
      const status = failure && typeof failure === "object" && "status" in failure ? (failure as { status: number }).status : 0;
      setError(status === 403 ? "WhatsApp works with EU and EEA numbers. Use Telegram instead." : status === 409 ? "This number is already linked." : "Couldn't start the link. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Connect WhatsApp"
      description={started ? "Send this code to Matrix on WhatsApp. It works for 10 minutes." : "We send nothing first: you message Matrix with a one-time code."}
      footer={started
        ? <>{started.deepLink ? <Button variant="primary" onClick={() => openExternal(started.deepLink!)}>Open WhatsApp</Button> : null}<Button variant="ghost" onClick={close}>Done</Button></>
        : <><Button variant="ghost" onClick={close}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void start()}>Get code</Button></>}
    >
      {started
        ? <p className="type-metric m-0 text-center tracking-[0.2em] text-text-primary">{started.code}</p>
        : (
          <Field label="Your WhatsApp number" hint="EU and EEA numbers, with the country code." error={error}>
            {(id) => <Input id={id} inputMode="tel" autoComplete="tel" placeholder="+49 151 2345678" value={phone} invalid={Boolean(error)} onChange={(event) => { setPhone(event.target.value.slice(0, 24)); setError(undefined); }} onKeyDown={(event) => { if (event.key === "Enter") void start(); }} />}
          </Field>
        )}
    </Dialog>
  );
}
