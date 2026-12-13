import { CollaborationRoleSchema, CollaborationSharedChatMessageSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

const SharedChatProjectionSchema = z.strictObject({
  mode: z.literal("shared"),
  membership: z.strictObject({
    role: CollaborationRoleSchema,
    memberCount: z.number().int().min(1).max(10_000),
  }),
});

export interface SharedChatMembershipProjection {
  role: "owner" | "editor" | "viewer";
  memberCount: number;
}

/** Read only the normalized server projection; incomplete data fails closed. */
export function sharedChatMembershipFromProjection(value: unknown): SharedChatMembershipProjection | null {
  const parsed = SharedChatProjectionSchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    role: parsed.data.membership.role,
    memberCount: parsed.data.membership.memberCount,
  };
}

export interface NativeSharedChatMessage {
  id: string;
  sequence: string;
  side: "human" | "ai";
  role: "user" | "assistant" | "tool" | "system";
  state: "pending" | "committed" | "failed";
  parts: z.infer<typeof CollaborationSharedChatMessageSchema>["parts"];
  attribution?: { actorId: string; displayName: string };
  /** Human messages only: Message team notes start no run; agent requests join the queue. */
  audience?: "team" | "agent";
  createdAt: string;
}

/**
 * Projects canonical shared history into the ordinary Chat timeline. Message team
 * notes stay in sequence with the agent requests they discuss (spec 2789 100.4).
 */
export function projectSharedChatTimeline(
  messages: readonly z.infer<typeof CollaborationSharedChatMessageSchema>[],
): NativeSharedChatMessage[] {
  return messages.map((message) => ({
    id: message.id,
    sequence: message.sequence,
    side: message.role === "user" ? "human" as const : "ai" as const,
    role: message.role,
    state: message.state,
    parts: message.parts,
    ...(message.role === "user" ? {
      attribution: message.actor,
      audience: message.purpose === "discussion" ? "team" as const : "agent" as const,
    } : {}),
    createdAt: message.createdAt,
  }));
}
