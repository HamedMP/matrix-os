/**
 * Dependencies of the factory Slack path. The integrator supplies them from the
 * Slack app composition (`createSlackApp`) and the factory platform core
 * (runtime-token scope, relay to the owner's main computer).
 */
import type { Context } from "hono";
import type { FactoryRelayMessageOf } from "@matrix-os/contracts/factory";
import type { SlackRepository } from "../../slack/repository.js";
import type { SlackApi, SlackAppConfig } from "../../slack/types.js";

export type FactorySlackEventMessage = FactoryRelayMessageOf<"slack.event">;

/**
 * `slack.event` payload the coordinator's Slack adapter parses
 * (`FactorySlackEventPayloadSchema` in the gateway adapter). Text is Slack's
 * raw message text, cut to 8 KiB; it is untrusted data.
 */
export interface FactorySlackEventPayload {
  user: string;
  text: string;
  ts: string;
  threadTs?: string;
  /** The linked Matrix user when the Slack user is linked and a current organization member; else null. */
  actorId: string | null;
  factoryId: string;
  organizationId: string;
  botUserId: string;
  truncated: boolean;
  /** Bounded thread context for a mention inside a thread (≤ 20 messages, ≤ 16 KiB). */
  context?: Array<{ user?: string; text: string; ts: string }>;
}

export interface PlatformFactorySlackDeps {
  config: SlackAppConfig;
  /** The Slack app's repository (installations and employee links). */
  slackRepository: Pick<SlackRepository, "getInstallation" | "getLink">;
  api: SlackApi;
  /** Clerk session (or native bearer) actor for the binding routes. */
  resolveActor(c: Context): Promise<string | null>;
  /** Fresh organization admin check. */
  requireOrgAdmin(input: { actorId: string; organizationId: string }): Promise<boolean>;
  isCurrentMember(input: { actorId: string; organizationId: string }): Promise<boolean>;
  /**
   * Whose main computer a factory channel delivers to. Null refuses the binding
   * (for example the factory owner is not allowlisted or not in the organization).
   */
  authorizeFactoryChannel(input: { actorId: string; organizationId: string; channelId: string; factoryId: string }): Promise<{ ownerId: string } | null>;
  /** Runtime token of the owner's main computer (primary slot only); null otherwise. */
  authenticateMainComputer(c: Context): Promise<{ ownerId: string } | null>;
  /** Relay a provider event to the owner's main computer (wakes it). 2xx means it was accepted. */
  forwardToOwner(input: { ownerId: string; message: FactorySlackEventMessage; signal: AbortSignal }): Promise<{ status: number }>;
  /** Public origin of employee avatar URLs; a post's `iconUrl` must be one of them. Omitted, every `iconUrl` is refused. */
  avatarOrigin?: string;
  now?: () => Date;
  log?: (message: string) => void;
}
