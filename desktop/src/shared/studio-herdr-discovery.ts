import { z } from "zod/v4";
import { HerdrImportTerminalSchema } from "@matrix-os/contracts/terminal-agent-status";
import { HC_TERMINAL_ADDRESS_PATTERN, HcTerminalIdSchema } from "@matrix-os/herdr-core-client/terminal";
import { LOCAL_TERMINAL_INVOKE, MachineCoreIdSchema } from "./local-terminals";

export const STUDIO_HERDR_MAX_SESSIONS = 16;
export const STUDIO_HERDR_MAX_TERMINALS = 512;
export const STUDIO_HERDR_MAX_FINISHED = 512;
const MAX_INVENTORY_ROWS = STUDIO_HERDR_MAX_TERMINALS + STUDIO_HERDR_MAX_FINISHED;
export const StudioHerdrSessionNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/);
export const StudioHerdrDiscoveryTerminalSchema = HerdrImportTerminalSchema.pick({ space: true, tab: true }).extend({
  address: HcTerminalIdSchema,
  createdAtMs: z.number().int().positive(),
  name: z.string().min(1).max(120),
  parentAddress: HcTerminalIdSchema.optional(),
  agent: z.string().min(1).max(32).optional(),
});

export const StudioHerdrAdoptionOmissionSchema = z.strictObject({
  address: z.string().regex(HC_TERMINAL_ADDRESS_PATTERN),
  reason: z.enum(["remote-source", "not-live", "missing-birth", "unlabelled", "missing-membership", "missing-name"]),
});
export type StudioHerdrAdoptionOmission = z.infer<typeof StudioHerdrAdoptionOmissionSchema>;

export const StudioHerdrDiscoverySessionSchema = z.discriminatedUnion("status", [
  z.strictObject({ session: StudioHerdrSessionNameSchema, status: z.literal("ready"), coreId: MachineCoreIdSchema,
    terminals: z.array(StudioHerdrDiscoveryTerminalSchema).max(STUDIO_HERDR_MAX_TERMINALS),
    omissions: z.array(StudioHerdrAdoptionOmissionSchema).max(MAX_INVENTORY_ROWS).optional(),
    unidentified: z.number().int().min(1).max(MAX_INVENTORY_ROWS).optional(),
    truncated: z.literal(true).optional() }),
  z.strictObject({ session: StudioHerdrSessionNameSchema, status: z.literal("unavailable") }),
]);

export const StudioHerdrDiscoverySchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ready"), sessions: z.array(StudioHerdrDiscoverySessionSchema).max(STUDIO_HERDR_MAX_SESSIONS) }),
  z.strictObject({ status: z.literal("unavailable") }),
]);
export type StudioHerdrDiscovery = z.infer<typeof StudioHerdrDiscoverySchema>;

export const StudioHerdrPaneRefSchema = z.strictObject({
  profileId: z.uuid(),
  session: StudioHerdrSessionNameSchema,
  coreId: MachineCoreIdSchema,
  address: HcTerminalIdSchema,
  createdAtMs: StudioHerdrDiscoveryTerminalSchema.shape.createdAtMs,
});
export type StudioHerdrPaneRef = z.infer<typeof StudioHerdrPaneRefSchema>;

const localAttach = LOCAL_TERMINAL_INVOKE["local-terminal:attach"];
export const STUDIO_HERDR_DISCOVERY_INVOKE = {
  "studio:herdr-attach": {
    request: localAttach.request.omit({ id: true }).extend({ ref: StudioHerdrPaneRefSchema }),
    response: localAttach.response,
  },
  "studio:herdr-discover": { request: z.strictObject({}), response: StudioHerdrDiscoverySchema },
} as const;
