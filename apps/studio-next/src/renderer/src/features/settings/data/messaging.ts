import {
  RabbitConnectionStatusSchema, RabbitLinkStartSchema, SlackWorkspaceListSchema,
  type RabbitChannel, type RabbitConnectionStatus, type RabbitLinkStart, type SlackWorkspaceSummary,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { request, SettingsRequestError } from "./api";

/**
 * 3g.3 Settings · Messaging (`3048:11353`) on the platform's messaging routes (forwarded by the door):
 * Telegram and WhatsApp links to your rabbit (`/api/messaging/rabbit/{channel}`, spec 2795) and the
 * Slack workspaces of your organization (`/api/slack/workspaces`, `/api/slack/install`).
 * A channel the server hasn't set up answers 503; the page shows that as "Not set up".
 */

export type ChannelView =
  | { state: "loading" }
  | { state: "off" }
  | { state: "error" }
  | { state: "ready"; status: RabbitConnectionStatus };

const Any = z.unknown();

export async function fetchRabbitStatus(channel: RabbitChannel): Promise<RabbitConnectionStatus | null> {
  try {
    return await request(`/api/messaging/rabbit/${channel}`, RabbitConnectionStatusSchema, { timeoutMs: 10_000 });
  } catch (error: unknown) {
    // Off (feature flag), not configured on this server, or not offered to this sign-in: not an error to show.
    if (error instanceof SettingsRequestError && [401, 403, 404, 503].includes(error.status)) return null;
    throw error;
  }
}

export function startRabbitLink(channel: RabbitChannel, phone?: string): Promise<RabbitLinkStart> {
  return request(`/api/messaging/rabbit/${channel}/link`, RabbitLinkStartSchema, {
    method: "POST", body: channel === "whatsapp" ? { phone: phone ?? "" } : {}, timeoutMs: 15_000,
  });
}

export async function confirmTelegramLink(linkId: string): Promise<void> {
  if (!z.uuid().safeParse(linkId).success) throw new SettingsRequestError(400, "invalid");
  await request(`/api/messaging/rabbit/telegram/link/${encodeURIComponent(linkId)}/confirm`, Any, { method: "POST", body: {}, timeoutMs: 10_000 });
}

export async function unlinkRabbit(channel: RabbitChannel): Promise<void> {
  await request(`/api/messaging/rabbit/${channel}/connection`, Any, { method: "DELETE", timeoutMs: 10_000 });
}

export async function fetchSlackWorkspaces(): Promise<SlackWorkspaceSummary[] | null> {
  try {
    return (await request("/api/slack/workspaces", SlackWorkspaceListSchema, { timeoutMs: 10_000 })).workspaces;
  } catch (error: unknown) {
    if (error instanceof SettingsRequestError && [401, 403, 404, 503].includes(error.status)) return null;
    throw error;
  }
}

/** Removes your own Slack link in that workspace (the install stays for the rest of the team). */
export async function unlinkSlack(teamId: string): Promise<void> {
  if (!/^T[A-Z0-9]{2,63}$/.test(teamId)) throw new SettingsRequestError(400, "invalid");
  await request(`/api/slack/workspaces/${encodeURIComponent(teamId)}/link`, Any, { method: "DELETE", timeoutMs: 10_000 });
}

const InstallSchema = z.object({ url: z.string().url().max(2000).refine((value) => value.startsWith("https://slack.com/")) });

export async function startSlackInstall(organizationId: string): Promise<string> {
  return (await request("/api/slack/install", InstallSchema, { method: "POST", body: { organizationId }, timeoutMs: 15_000 })).url;
}

/** E.164 digits only, as the link route accepts (7-15 digits, no leading 0). */
export function normalizePhone(value: string): string | null {
  const digits = value.replace(/[\s().-]/g, "").replace(/^\+/, "");
  return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

/** One line under the channel name, as Figma writes it. */
export function channelLine(channel: RabbitChannel, view: ChannelView): string {
  if (view.state === "loading") return "Checking…";
  if (view.state === "off") return channel === "whatsapp" ? "Not set up on this server · EU and EEA numbers" : "Not set up on this server";
  if (view.state === "error") return "Couldn't check. It retries by itself.";
  const { status } = view;
  switch (status.state) {
    case "linked": return `Connected as ${status.maskedHandle ?? (channel === "telegram" ? "your Telegram" : "your number")}`;
    case "confirm": return `${status.maskedHandle ?? "Someone"} pressed Start. Confirm it's you.`;
    case "linking": return channel === "telegram" ? "Waiting for you to press Start in Telegram" : `Send the code from ${status.maskedHandle ?? "your phone"}`;
    case "unavailable": return "Not available right now";
    case "not_linked": return channel === "whatsapp" ? "Link with a one-time code" : "Link with one tap in Telegram";
  }
}

export function slackLine(workspaces: SlackWorkspaceSummary[] | null | undefined): string {
  if (workspaces === undefined) return "Checking…";
  if (workspaces === null) return "Not set up on this server";
  const active = workspaces.filter((workspace) => workspace.state === "active");
  if (active.length === 0) return "Add Matrix to your team's workspace";
  if (active.length === 1) return `Connected to ${active[0]!.teamName ?? "one workspace"}`;
  return `Connected to ${active.length} workspaces`;
}
