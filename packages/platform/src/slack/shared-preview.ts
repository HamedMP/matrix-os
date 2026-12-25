import { createHmac } from "node:crypto";
import { z } from "zod/v4";
import { SlackPrivatePreviewTargetSchema } from "@matrix-os/contracts/slack-bridge";
import { HostBundleVersionSchema, PublicIPv4Schema } from "../customer-vps-schema.js";
import { isPrivatePreviewMachine } from "../customer-vps-preview.js";
import { privatePreviewExpiresAt } from "../private-preview-access.js";
import type { Kysely } from "kysely";
import type { PlatformDatabase, PlatformDB } from "../db.js";
import { ActorIdSchema, OrganizationIdSchema, SlackTeamIdSchema, SlackUserIdSchema } from "./types.js";

// This pin is supplied by the operator, never by a browser or the inbound Gateway.
const SharedSlackHomeSchema = z.strictObject({
  publicIPv4: PublicIPv4Schema.refine(ip => {
    const [a, b, c] = ip.split(".").map(Number);
    return !(a === 100 && b >= 64 && b <= 127 || a === 192 && (b === 0 && (c === 0 || c === 2) || b === 88 && c === 99)
      || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113);
  }),
  tlsSpkiSha256: z.string().regex(/^[a-f0-9]{64}$/),
  provisionedAt: z.iso.datetime(),
  confirmedBundleVersion: HostBundleVersionSchema.regex(/^v\d{4}\.\d{2}\.\d{2}-pr[1-9]\d{0,8}(?:-\d+-\d+)?-[0-9a-f]{7}$/),
});
const profile = z.strictObject({
  ownerId: ActorIdSchema,
  organizationId: OrganizationIdSchema,
  internalOrganizationId: OrganizationIdSchema,
  teamId: SlackTeamIdSchema,
  channelIds: z.array(z.string().regex(/^[CG][A-Z0-9]{2,63}$/)).min(1).max(2),
  // The installation's callback tag stays stable when the collaboration PR changes.
  mentionTarget: SharedSlackHomeSchema.pick({ publicIPv4: true, tlsSpkiSha256: true }).extend({
    handle: z.string().regex(/^pr-[1-9][0-9]{0,8}$/),
    machineId: z.uuid(), scopeId: z.uuid(), channelId: z.string().regex(/^[CG][A-Z0-9]{2,63}$/),
  }).optional(),
  members: z.array(z.strictObject({
    actorId: ActorIdSchema, slackUserId: SlackUserIdSchema,
    handle: SlackPrivatePreviewTargetSchema.shape.handle, machineId: SlackPrivatePreviewTargetSchema.shape.machineId,
    home: SharedSlackHomeSchema.optional(),
  })).min(1).max(2),
});
type Member = z.infer<typeof profile>["members"][number];

// Derive on the isolated Platform. Only the resulting per-machine Slack token belongs on a Gateway.
export function buildSharedSlackPreviewToken(member: Member, origin: string, secret: string): string {
  if (!member.home || !secret) throw new Error("Slack home unavailable");
  return createHmac("sha256", secret).update(JSON.stringify([
    "matrix-slack-private-preview:v1", origin, member.actorId, member.slackUserId, member.handle, member.machineId,
    member.home.confirmedBundleVersion, member.home.provisionedAt, member.home.publicIPv4, member.home.tlsSpkiSha256,
  ])).digest("hex");
}

export function loadSharedSlackPreview(env: NodeJS.ProcessEnv, tag?: string) {
  const raw = env.SLACK_PREVIEW_SHARED_WORKSPACE;
  if (raw === undefined) return;
  if (env.PLATFORM_PREVIEW !== "true" || !tag || !/^pr-[1-9][0-9]{0,8}$/.test(tag)
    || !env.SLACK_PUBLIC_BASE_URL || !env.SLACK_PUBLIC_BASE_URL.startsWith("https://" + tag + "---")
    || !SlackPrivatePreviewTargetSchema.shape.platformOrigin.safeParse(env.SLACK_PUBLIC_BASE_URL).success
    || Object.keys(env).some(key => key.startsWith("SLACK_DEV_") || (key.startsWith("SLACK_PREVIEW_")
      && !["SLACK_PREVIEW_RUNTIME_HANDLE","SLACK_PREVIEW_SHARED_WORKSPACE"].includes(key)))) {
    throw new Error("Slack shared Preview requires a dedicated callback");
  }
  const scope = profile.parse(JSON.parse(raw));
  const { members, channelIds, internalOrganizationId, ownerId, mentionTarget } = scope;
  const homes = members.flatMap(member => member.home ? [member.home] : []);
  if (internalOrganizationId !== env.MATRIX_INTERNAL_CLERK_ORG_ID || !members.some(m => m.actorId === ownerId)
    || (mentionTarget && (!channelIds.includes(mentionTarget.channelId) || members.some(m =>
      m.machineId === mentionTarget.machineId || m.home?.publicIPv4 === mentionTarget.publicIPv4
      || m.home?.tlsSpkiSha256 === mentionTarget.tlsSpkiSha256)))
    || members.some(m => m.home && !m.home.confirmedBundleVersion.includes("-pr" + m.handle.split("-")[1] + "-"))
    || new Set(homes.map(h => h.confirmedBundleVersion)).size > 1
    || new Set(homes.map(h => h.publicIPv4)).size !== homes.length
    || new Set(homes.map(h => h.tlsSpkiSha256)).size !== homes.length
    || new Set(channelIds).size !== channelIds.length
    || (["actorId", "slackUserId", "handle", "machineId"] as const).some(key =>
      new Set(members.map(m => m[key])).size !== members.length)) {
    throw new Error("Invalid Slack shared Preview roster");
  }
  return { ...scope, mentionTarget: mentionTarget && { ...mentionTarget, ownerId },
    platformOrigin: env.SLACK_PUBLIC_BASE_URL, slackUserIds: members.map(m => m.slackUserId),
    actorIdBySlackUserId: Object.fromEntries(members.map(m => [m.slackUserId, m.actorId])) };
}

export const SharedSlackMachineSchema = SharedSlackHomeSchema.extend({
  handle: SlackPrivatePreviewTargetSchema.shape.handle, runtimeSlot: z.string(), machineId: z.uuid(), clerkUserId: ActorIdSchema,
  provisioningClass: z.literal("private-preview"), sourcePr: z.number().int().positive(), substrate: z.literal("vps"),
  accessClerkUserIds: z.array(z.string()).max(0), status: z.literal("running"), activationState: z.literal("authorized"),
  deletedAt: z.null(),
});

// Use exactly the same projection for admission, readback and delivery. The ordinary
// UserMachineRecord intentionally omits the enrolled TLS key.
export function selectSharedSlackMachines(db: Kysely<PlatformDatabase>) {
  return db.selectFrom("user_machines").select([
    "machine_id as machineId", "clerk_user_id as clerkUserId", "handle", "runtime_slot as runtimeSlot",
    "provisioning_class as provisioningClass", "access_clerk_user_ids as accessClerkUserIds", "status",
    "activation_state as activationState", "deleted_at as deletedAt", "substrate", "public_ipv4 as publicIPv4",
    "source_pr as sourcePr", "confirmed_bundle_version as confirmedBundleVersion", "provisioned_at as provisionedAt",
    "tls_spki_sha256 as tlsSpkiSha256",
  ]);
}

export async function hasSharedSlackHome(db: PlatformDB, member: Member): Promise<boolean> {
  if (!member.home) return false;
  await db.ready;
  const row = await selectSharedSlackMachines(db.executor).where("machine_id", "=", member.machineId).executeTakeFirst();
  return matchesSharedSlackHome(row, member);
}

// A re-created, expired, shared or production machine cannot inherit the old subscription.
export function matchesSharedSlackHome(row: unknown, member: Member | undefined): boolean {
  const result = SharedSlackMachineSchema.safeParse(row);
  if (!member?.home || !result.success) return false;
  const machine = result.data;
  if (!isPrivatePreviewMachine(machine) || machine.tlsSpkiSha256 !== member.home.tlsSpkiSha256
    || machine.sourcePr !== Number(member.handle.split("-")[1])
    || machine.confirmedBundleVersion !== member.home.confirmedBundleVersion || machine.publicIPv4 !== member.home.publicIPv4
    || machine.provisionedAt !== member.home.provisionedAt || Date.parse(machine.provisionedAt) > Date.now()
    || machine.clerkUserId !== member.actorId || machine.machineId !== member.machineId || machine.handle !== member.handle) return false;
  const expires = privatePreviewExpiresAt(machine.provisionedAt);
  return !!expires && Date.parse(expires) > Date.now();
}
