import { z } from "zod/v4";
import { SafeDisplayStringSchema, TerminalTabSchema } from "@matrix-os/contracts";

const GroupId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** Facts on an opted-in owner stream. The surrounding row holds the canonical ref. */
export const TerminalSidebarFactsSchema = z.strictObject({
  incarnation: TerminalTabSchema.shape.incarnation.unwrap(),
  workspaceTab: z.strictObject({
    workspaceId: GroupId,
    workspaceName: SafeDisplayStringSchema.optional(),
    tabId: GroupId,
    tabName: SafeDisplayStringSchema.optional(),
  }),
  foreground: z.strictObject({ name: SafeDisplayStringSchema, agent: GroupId.optional() }).optional(),
  agentSessionTitle: SafeDisplayStringSchema.optional(),
});

export type TerminalSidebarFacts = z.infer<typeof TerminalSidebarFactsSchema>;
