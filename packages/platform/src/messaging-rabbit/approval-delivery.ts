import { z } from "zod/v4";

const ClosedNotice = z.object({
  kind: z.literal("run"), owner: z.string(), connectionId: z.string(),
  notified: z.array(z.string()).max(20),
  noticeRetry: z.object({ approvalId: z.string(), attempts: z.number().int().positive() }),
});

/** Successful and ambiguous sends remove the rejection counter. Only a closed, rejected sequence keeps both fields. */
export function hasRejectedApprovalNotice(payload: unknown, owner: string, connectionId: string): boolean {
  const parsed = ClosedNotice.safeParse(payload);
  return parsed.success && parsed.data.owner === owner && parsed.data.connectionId === connectionId
    && parsed.data.notified.includes(parsed.data.noticeRetry.approvalId);
}
