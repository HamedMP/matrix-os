import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import { BotBaseRevisionSchema, BotInteractionIdSchema } from "#bots/ids";
import { ResolveBotInteractionResponseSchema } from "#bots/interactions";
import { CanonicalChatIdSchema } from "#canonical-chat";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  EmployeeMailboxState, MailAddress, MailIdentities, MailboxChoice, MailboxInbox, MailboxScope, MailboxUpdate,
  HatchCommitRequestSchema, HatchCommitResponseSchema, HatchDraftCreateRequestSchema, HatchDraftDiscardRequestSchema,
  HatchDraftIdSchema, HatchDraftListQuerySchema, HatchDraftListResponseSchema, HatchDraftPatchRequestSchema, HatchDraftResponseSchema,
  RabbitActivityQuerySchema, RabbitActivityResponseSchema, RabbitAutonomyRequestSchema, RabbitGetResponseSchema,
  RabbitIdSchema, RabbitLifeEventSchema, RabbitListQuerySchema, RabbitListResponseSchema, RabbitMemoryEditRequestSchema,
  RabbitMemoryItemIdSchema, RabbitMemoryItemResponseSchema, RabbitMemoryListResponseSchema, RabbitMemoryPinRequestSchema,
  RabbitNeedGrantResponseSchema, RabbitNeedItemIdSchema, RabbitNeedSnoozeResponseSchema, RabbitNeedsYouResponseSchema, RabbitPatchRequestSchema, RabbitPauseRequestSchema, RabbitProfileResponseSchema,
  RabbitRelationshipCreateRequestSchema, RabbitRelationshipIdSchema, RabbitRelationshipListResponseSchema, RabbitRelationshipSchema,
  RabbitRevisionRequestSchema, RabbitRoutineDayQuerySchema, RabbitRoutineDayResponseSchema, RabbitRunDetailSchema,
  RabbitSkillsResponseSchema, RabbitTaskIdSchema, RabbitTemplateListResponseSchema,
  WarrenCardCreateRequestSchema, WarrenCardDeleteRequestSchema, WarrenCardIdSchema, WarrenCardPatchRequestSchema, WarrenCardSchema,
  WarrenCreateRequestSchema, WarrenDeleteRequestSchema, WarrenIdSchema, WarrenListResponseSchema,
  WarrenMemberRequestSchema, WarrenMemoryCreateRequestSchema, WarrenMemoryIdSchema, WarrenResponseSchema,
} from "@matrix-os/contracts/rabbits";

export const SCOPES = {
  "rabbits.read": { tier: "ordinary", title: "See your rabbits, their work and their warrens", warning: "" },
  "rabbits.write": {
    tier: "risky", title: "Hatch and manage rabbits on your computer",
    warning: "This can change which rabbits run and edit their profiles, memory and warrens.",
  },
  "rabbits.approve": {
    tier: "risky", title: "Approve rabbit actions and change autonomy",
    warning: "Only you can approve what your rabbits may do.", humanOnly: true,
  },
} as const satisfies Record<string, AppOsScopeDefinition>;

function call<Scope extends keyof typeof SCOPES, Input extends z.ZodType, Output extends z.ZodType>(
  scope: Scope, input: Input, output: Output,
) {
  return { since: 1, kind: "call", target: "gateway", surfaces: "all", scope, input, output } as const;
}

const Empty = z.strictObject({});
const RabbitRef = z.strictObject({ rabbitId: RabbitIdSchema });
const MailboxRef = RabbitRef.extend(MailboxScope.shape);
const MemoryRef = { rabbitId: RabbitIdSchema, itemId: RabbitMemoryItemIdSchema };
const WarrenRef = z.strictObject({ warrenId: WarrenIdSchema });
const WarrenCardRef = { warrenId: WarrenIdSchema, cardId: WarrenCardIdSchema };
const Removed = z.strictObject({ removed: z.literal(true) });

/**
 * WS-6, spec 2784. The gateway must apply the Rabbits gate (including
 * studio_v2 and studio_v2_rabbits) and resolve ownership on the selected computer.
 */
export const OPERATIONS = {
  "rabbits.list": call("rabbits.read", RabbitListQuerySchema, RabbitListResponseSchema),
  "rabbits.get": call("rabbits.read", RabbitRef, RabbitGetResponseSchema),
  "rabbits.mailbox.state": call("rabbits.approve", MailboxRef, EmployeeMailboxState),
  "rabbits.mailbox.accounts": call("rabbits.approve", MailboxRef, z.strictObject({ accounts: z.array(MailboxChoice).max(50) })),
  "rabbits.mailbox.identities": call("rabbits.approve", MailboxRef.extend(MailIdentities.shape), z.strictObject({ primary: MailAddress.nullable(), addresses: z.array(MailAddress).max(100) })),
  "rabbits.mailbox.update": call("rabbits.approve", MailboxRef.extend(MailboxUpdate.shape), EmployeeMailboxState),
  "rabbits.mailbox.inbox": call("rabbits.approve", MailboxRef, MailboxInbox),
  "rabbits.profile": call("rabbits.read", RabbitRef, RabbitProfileResponseSchema),
  // The gateway requires an interactive owner for a patch with workIdentity, including clearing it.
  "rabbits.update": call("rabbits.write", z.strictObject({ ...RabbitRef.shape, patch: RabbitPatchRequestSchema }), RabbitProfileResponseSchema),
  "rabbits.pause": call("rabbits.write", z.strictObject({ ...RabbitRef.shape, ...RabbitPauseRequestSchema.shape }), RabbitProfileResponseSchema),
  "rabbits.resume": call("rabbits.write", z.strictObject({ ...RabbitRef.shape, ...RabbitRevisionRequestSchema.shape }), RabbitProfileResponseSchema),
  "rabbits.archive": call("rabbits.write", z.strictObject({ ...RabbitRef.shape, ...RabbitRevisionRequestSchema.shape }), z.strictObject({ archived: z.literal(true) })),
  "rabbits.unarchive": call("rabbits.write", RabbitRef, RabbitProfileResponseSchema),
  "rabbits.autonomy.set": call("rabbits.approve", z.strictObject({ ...RabbitRef.shape, ...RabbitAutonomyRequestSchema.shape }), RabbitProfileResponseSchema),
  "rabbits.handle.resolve": call(
    "rabbits.read",
    z.strictObject({ handle: z.string().regex(/^@?[A-Za-z0-9][A-Za-z0-9-]{0,31}$/) }),
    RabbitGetResponseSchema.shape.rabbit.pick({ rabbitId: true, handle: true, name: true }),
  ),
  "rabbits.life_events.list": call("rabbits.read", RabbitRef, z.strictObject({ events: z.array(RabbitLifeEventSchema).max(32) })),

  "rabbits.memory.list": call("rabbits.read", RabbitRef, RabbitMemoryListResponseSchema),
  "rabbits.memory.pin": call("rabbits.write", z.strictObject({ ...MemoryRef, ...RabbitMemoryPinRequestSchema.shape }), RabbitMemoryItemResponseSchema),
  "rabbits.memory.unpin": call("rabbits.write", z.strictObject({ ...MemoryRef, ...RabbitMemoryPinRequestSchema.shape }), RabbitMemoryItemResponseSchema),
  "rabbits.memory.edit": call("rabbits.write", z.strictObject({ ...MemoryRef, ...RabbitMemoryEditRequestSchema.shape }), RabbitMemoryItemResponseSchema),

  "rabbits.drafts.create": call("rabbits.write", HatchDraftCreateRequestSchema, HatchDraftResponseSchema),
  "rabbits.drafts.list": call("rabbits.read", HatchDraftListQuerySchema.strict(), HatchDraftListResponseSchema),
  "rabbits.drafts.get": call("rabbits.read", z.strictObject({ draftId: HatchDraftIdSchema }), HatchDraftResponseSchema),
  "rabbits.drafts.update": call("rabbits.write", z.strictObject({ draftId: HatchDraftIdSchema, patch: HatchDraftPatchRequestSchema }), HatchDraftResponseSchema),
  "rabbits.drafts.discard": call(
    "rabbits.write", z.strictObject({ draftId: HatchDraftIdSchema, ...HatchDraftDiscardRequestSchema.shape }),
    z.strictObject({ discarded: z.literal(true) }),
  ),
  // The gateway accepts confirmSettings only from an interactive owner at the checked draft revision.
  "rabbits.drafts.hatch": call("rabbits.write", z.strictObject({ draftId: HatchDraftIdSchema, ...HatchCommitRequestSchema.shape }), HatchCommitResponseSchema),
  "rabbits.templates.list": call("rabbits.read", Empty, RabbitTemplateListResponseSchema),

  "rabbits.needs.items": call("rabbits.read", RabbitRef, RabbitNeedsYouResponseSchema),
  // Only the approval action exposed by the Rabbits UI. Resolve against the canonical chat interaction.
  "rabbits.needs.approve": call(
    "rabbits.approve",
    z.strictObject({ chatId: CanonicalChatIdSchema, interactionId: BotInteractionIdSchema, baseRevision: BotBaseRevisionSchema }),
    ResolveBotInteractionResponseSchema,
  ),
  // R.10 Grant and continue: saves the standing Allow the gateway derives from this pending approval, at the profile
  // revision. It never approves the call (rabbits.needs.approve does) and never takes a class from the caller.
  "rabbits.needs.grant": call(
    "rabbits.approve",
    z.strictObject({ ...RabbitRef.shape, itemId: RabbitNeedItemIdSchema, ...RabbitRevisionRequestSchema.shape }),
    RabbitNeedGrantResponseSchema,
  ),
  // R.10 Ask me later: hides the item for a fixed hour; what it stands for stays pending.
  "rabbits.needs.snooze": call("rabbits.write", z.strictObject({ ...RabbitRef.shape, itemId: RabbitNeedItemIdSchema }), RabbitNeedSnoozeResponseSchema),
  "rabbits.skills.list": call("rabbits.read", RabbitRef, RabbitSkillsResponseSchema),
  "rabbits.activity.list": call("rabbits.read", z.strictObject({ ...RabbitRef.shape, ...RabbitActivityQuerySchema.shape }), RabbitActivityResponseSchema),
  "rabbits.activity.get": call("rabbits.read", z.strictObject({ ...RabbitRef.shape, taskId: RabbitTaskIdSchema }), RabbitRunDetailSchema),

  "rabbits.warrens.list": call("rabbits.read", Empty, WarrenListResponseSchema),
  "rabbits.warrens.create": call("rabbits.write", WarrenCreateRequestSchema, WarrenResponseSchema),
  "rabbits.warrens.get": call("rabbits.read", WarrenRef, WarrenResponseSchema),
  "rabbits.warrens.remove": call("rabbits.write", z.strictObject({ ...WarrenRef.shape, ...WarrenDeleteRequestSchema.shape }), Removed),
  "rabbits.warrens.members.add": call("rabbits.write", z.strictObject({ ...WarrenRef.shape, ...WarrenMemberRequestSchema.shape }), WarrenResponseSchema),
  "rabbits.warrens.members.remove": call("rabbits.write", z.strictObject({ ...WarrenRef.shape, ...WarrenMemberRequestSchema.shape }), WarrenResponseSchema),
  "rabbits.warrens.cards.add": call("rabbits.write", z.strictObject({ ...WarrenRef.shape, ...WarrenCardCreateRequestSchema.shape }), z.strictObject({ card: WarrenCardSchema })),
  "rabbits.warrens.cards.move": call("rabbits.write", z.strictObject({ ...WarrenCardRef, patch: WarrenCardPatchRequestSchema }), z.strictObject({ card: WarrenCardSchema })),
  "rabbits.warrens.cards.remove": call("rabbits.write", z.strictObject({ ...WarrenCardRef, ...WarrenCardDeleteRequestSchema.shape }), Removed),
  "rabbits.warrens.memory.add": call("rabbits.write", z.strictObject({ ...WarrenRef.shape, ...WarrenMemoryCreateRequestSchema.shape }), WarrenResponseSchema),
  "rabbits.warrens.memory.remove": call("rabbits.write", z.strictObject({ ...WarrenRef.shape, itemId: WarrenMemoryIdSchema }), Removed),

  "rabbits.relationships.list": call("rabbits.read", Empty, RabbitRelationshipListResponseSchema),
  "rabbits.relationships.add": call("rabbits.write", RabbitRelationshipCreateRequestSchema, z.strictObject({ relationship: RabbitRelationshipSchema })),
  "rabbits.relationships.remove": call("rabbits.write", z.strictObject({ relationshipId: RabbitRelationshipIdSchema }), Removed),
  "rabbits.routine.day": call("rabbits.read", RabbitRoutineDayQuerySchema, RabbitRoutineDayResponseSchema),
} as const satisfies Record<string, Omit<Extract<AppOsOperation, { kind: "call" }>, "scope"> & { scope: keyof typeof SCOPES }>;

const read = ["app", "view", "token"] as const;
const write = ["token"] as const;
const owner = [] as const;
function binding<Grantees extends PublicApiBinding["grantableTo"]>(title: string, grantableTo: Grantees) {
  return { title, stability: "beta", grantableTo, http: true } as const;
}

export const BINDINGS = {
  "rabbits.list": binding("List rabbits", read),
  "rabbits.get": binding("Show a rabbit", read),
  "rabbits.mailbox.state": binding("Read employee mailbox settings", owner),
  "rabbits.mailbox.accounts": binding("List connected mail accounts", owner),
  "rabbits.mailbox.identities": binding("List verified sending addresses", owner),
  "rabbits.mailbox.update": binding("Delegate or revoke a mailbox", owner),
  "rabbits.mailbox.inbox": binding("Read recent employee mail", owner),
  "rabbits.profile": binding("Read a rabbit profile", read),
  "rabbits.update": binding("Edit a rabbit profile", write),
  "rabbits.pause": binding("Pause a rabbit", write),
  "rabbits.resume": binding("Resume a rabbit", write),
  "rabbits.archive": binding("Retire a rabbit", write),
  "rabbits.unarchive": binding("Restore a rabbit", write),
  "rabbits.autonomy.set": binding("Change rabbit autonomy", owner),
  "rabbits.handle.resolve": binding("Find a rabbit by handle", read),
  "rabbits.life_events.list": binding("List a rabbit's life events", read),
  "rabbits.memory.list": binding("List rabbit memories", read),
  "rabbits.memory.pin": binding("Pin a rabbit memory", write),
  "rabbits.memory.unpin": binding("Unpin a rabbit memory", write),
  "rabbits.memory.edit": binding("Edit a rabbit memory", write),
  "rabbits.drafts.create": binding("Start a Hatch draft", write),
  "rabbits.drafts.list": binding("List Hatch drafts", read),
  "rabbits.drafts.get": binding("Read a Hatch draft", read),
  "rabbits.drafts.update": binding("Edit a Hatch draft", write),
  "rabbits.drafts.discard": binding("Discard a Hatch draft", write),
  "rabbits.drafts.hatch": binding("Hatch a rabbit", write),
  "rabbits.templates.list": binding("List rabbit templates", read),
  "rabbits.needs.items": binding("List items that need your attention", read),
  "rabbits.needs.approve": binding("Approve a rabbit action", owner),
  "rabbits.needs.grant": binding("Allow a rabbit action from now on", owner),
  "rabbits.needs.snooze": binding("Ask about an item later", write),
  "rabbits.skills.list": binding("List rabbit skills", read),
  "rabbits.activity.list": binding("List a rabbit's runs", read),
  "rabbits.activity.get": binding("Show a rabbit run", read),
  "rabbits.warrens.list": binding("List warrens", read),
  "rabbits.warrens.create": binding("Create a warren", write),
  "rabbits.warrens.get": binding("Read a warren", read),
  "rabbits.warrens.remove": binding("Remove a warren", write),
  "rabbits.warrens.members.add": binding("Add a warren member", write),
  "rabbits.warrens.members.remove": binding("Remove a warren member", write),
  "rabbits.warrens.cards.add": binding("Add a warren card", write),
  "rabbits.warrens.cards.move": binding("Move or edit a warren card", write),
  "rabbits.warrens.cards.remove": binding("Remove a warren card", write),
  "rabbits.warrens.memory.add": binding("Add a warren memory", write),
  "rabbits.warrens.memory.remove": binding("Remove a warren memory", write),
  "rabbits.relationships.list": binding("List rabbit relationships", read),
  "rabbits.relationships.add": binding("Add a rabbit relationship", write),
  "rabbits.relationships.remove": binding("Remove a rabbit relationship", write),
  "rabbits.routine.day": binding("Read a day of rabbit routines", read),
} as const satisfies Record<keyof typeof OPERATIONS, PublicApiBinding>;
