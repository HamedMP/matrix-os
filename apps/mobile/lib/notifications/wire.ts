import { z } from "zod/v4";
import {
  CanonicalChatIdSchema, MatrixComputerHandleSchema, NotificationDismissDataSchema, ThreadIdSchema,
} from "@matrix-os/contracts";

export const NotificationTargetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat"), chatId: CanonicalChatIdSchema }),
  z.object({ type: z.literal("thread"), threadId: ThreadIdSchema }),
]);
export type NotificationTarget = z.infer<typeof NotificationTargetSchema>;

const NotificationAlertDataSchema = z.object({
  v: z.literal(1),
  notificationId: z.uuid(),
  handle: MatrixComputerHandleSchema,
  target: NotificationTargetSchema,
});

export function parseNotificationAlert(data: unknown) {
  const parsed = NotificationAlertDataSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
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
