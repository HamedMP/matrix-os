import { z } from "zod/v4";
import { PushApprovalPayloadSchema } from "@matrix-os/contracts/mobile";
import {
  CanonicalChatIdSchema, NotificationDismissDataSchema, NotificationRuntimeIdentitySchema, ThreadIdSchema,
} from "@matrix-os/contracts";

export const NotificationTargetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat"), chatId: CanonicalChatIdSchema }),
  z.object({ type: z.literal("thread"), threadId: ThreadIdSchema }),
]);
export type NotificationTarget = z.infer<typeof NotificationTargetSchema>;

const NotificationAlertDataSchema = NotificationRuntimeIdentitySchema.extend({
  v: z.literal(1),
  notificationId: z.uuid(),
  target: NotificationTargetSchema,
  /** Approval action block for actions_v1 devices (spec 2794); read by lib/notifications/mobile-actions.ts. */
  mobileAction: PushApprovalPayloadSchema.optional(),
});

export function parseNotificationAlert(data: unknown) {
  const parsed = NotificationAlertDataSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export interface NotificationRuntime {
  handle: string;
  runtimeSlot: string;
}

export function sameNotificationRuntime(
  left: { handle: string | null; runtimeSlot?: string | null },
  right: { handle: string | null; runtimeSlot?: string | null },
): boolean {
  return left.handle !== null && left.runtimeSlot != null
    && left.handle === right.handle && left.runtimeSlot === right.runtimeSlot;
}

const TaskEnvelopeSchema = z.object({
  notification: z.null(),
  data: z.object({ dataString: z.unknown().optional() }).passthrough(),
});

export function parseNotificationDismiss(envelope: unknown) {
  const task = TaskEnvelopeSchema.safeParse(envelope);
  if (!task.success) return null;
  let message: unknown = task.data.data;
  const { dataString } = task.data.data;
  if (dataString !== undefined) {
    if (typeof dataString !== "string" || dataString.length > 1_024) return null;
    try {
      message = JSON.parse(dataString);
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  }
  const parsed = NotificationDismissDataSchema.safeParse(message);
  return parsed.success ? parsed.data : null;
}
