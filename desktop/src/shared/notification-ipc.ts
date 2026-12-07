import { CanonicalChatIdSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

// Kernel notifications also address pre-canonical thread IDs.
export const DesktopNotificationTargetSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("chat"), chatId: CanonicalChatIdSchema }),
  z.strictObject({ type: z.literal("thread"), threadId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }),
]);
export const DesktopNotificationSessionSchema = z.strictObject({
  runtimeSlot: z.string().min(1).max(64),
  authGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export const DesktopNotificationOpenSchema = z.strictObject({
  target: DesktopNotificationTargetSchema,
  session: DesktopNotificationSessionSchema.optional(),
});
export const DesktopNotificationViewSchema = DesktopNotificationSessionSchema.extend({
  viewingChatId: CanonicalChatIdSchema.nullable(),
  runActiveInView: z.boolean(),
}).strict();
export type DesktopNotificationOpen = z.infer<typeof DesktopNotificationOpenSchema>;
export type DesktopNotificationSession = z.infer<typeof DesktopNotificationSessionSchema>;
export type DesktopNotificationView = z.infer<typeof DesktopNotificationViewSchema>;
