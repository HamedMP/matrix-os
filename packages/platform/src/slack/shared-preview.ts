import { z } from "zod/v4";
import { PRIVATE_PREVIEW_HANDLE_PATTERN } from "../customer-vps-schema.js";
import { isPrivatePreviewMachine } from "../customer-vps-preview.js";
import { privatePreviewExpiresAt } from "../private-preview-access.js";
import type { UserMachineRecord } from "../db.js";
import { ActorIdSchema, OrganizationIdSchema, SlackTeamIdSchema, SlackUserIdSchema } from "./types.js";

const profile = z.strictObject({
  ownerId: ActorIdSchema,
  organizationId: OrganizationIdSchema,
  internalOrganizationId: OrganizationIdSchema,
  teamId: SlackTeamIdSchema,
  channelIds: z.array(z.string().regex(/^[CG][A-Z0-9]{2,63}$/)).min(1).max(2),
  members: z.array(z.strictObject({
    actorId: ActorIdSchema, slackUserId: SlackUserIdSchema,
    handle: z.string().regex(PRIVATE_PREVIEW_HANDLE_PATTERN), machineId: z.uuid().lowercase(),
  })).min(1).max(2),
});
type Member = z.infer<typeof profile>["members"][number];

export function loadSharedSlackPreview(env: NodeJS.ProcessEnv, tag?: string) {
  const raw = env.SLACK_PREVIEW_SHARED_WORKSPACE;
  if (raw === undefined) return;
  if (env.PLATFORM_PREVIEW !== "true" || !tag || !/^pr-[1-9][0-9]{0,8}$/.test(tag)
    || !env.SLACK_PUBLIC_BASE_URL || !env.SLACK_PUBLIC_BASE_URL.startsWith("https://" + tag + "---")
    || !/^https:\/\/pr-\d+---matrix-platform-preview-[a-z0-9]+(?:-[a-z0-9]+)*\.a\.run\.app$/.test(env.SLACK_PUBLIC_BASE_URL)
    || Object.keys(env).some(key => key.startsWith("SLACK_DEV_") || (key.startsWith("SLACK_PREVIEW_")
      && !["SLACK_PREVIEW_RUNTIME_HANDLE","SLACK_PREVIEW_SHARED_WORKSPACE"].includes(key)))) {
    throw new Error("Slack shared Preview requires a dedicated callback");
  }
  const scope = profile.parse(JSON.parse(raw));
  const { members, channelIds, internalOrganizationId, ownerId } = scope;
  if (internalOrganizationId !== env.MATRIX_INTERNAL_CLERK_ORG_ID || !members.some(m => m.actorId === ownerId)
    || new Set(channelIds).size !== channelIds.length
    || (["actorId", "slackUserId", "handle", "machineId"] as const).some(key =>
      new Set(members.map(m => m[key])).size !== members.length)) {
    throw new Error("Invalid Slack shared Preview roster");
  }
  return { ...scope, slackUserIds: members.map(m => m.slackUserId),
    actorIdBySlackUserId: Object.fromEntries(members.map(m => [m.slackUserId, m.actorId])) };
}

// A re-created, expired, shared or production machine cannot inherit the old subscription.
export function matchesSharedSlackHome(machine: UserMachineRecord | undefined, member: Member | undefined): machine is UserMachineRecord {
  if (!member || !machine || !isPrivatePreviewMachine(machine) || machine.status !== "running"
    || machine.activationState !== "authorized" || !machine.publicIPv4 || machine.deletedAt
    || machine.clerkUserId !== member.actorId || machine.machineId !== member.machineId || machine.handle !== member.handle) return false;
  const expires = privatePreviewExpiresAt(machine.provisionedAt);
  return !!expires && Date.parse(expires) > Date.now();
}
