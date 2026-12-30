import { z } from "zod/v4";
import { ProgrammeIdSchema } from "./ids.js";

/**
 * Events on the `discovery.events` stream (topic `discovery:<pid>`). Like WS-6's
 * events they carry ids and allowlisted state only, never names, emails, quotes
 * or transcript text; clients refetch the resource.
 */
export const DISCOVERY_EVENT_TYPES = [
  "programme.updated",
  "invitation.changed",
  "session.state",
  "session.shared",
  "finding.upserted",
  "name_reveal.changed",
  "capture.changed",
  "import.progress",
  "map.updated",
  "sop.changed",
  "idea.changed",
  "project.moved",
  "automation.report",
  "job.state",
] as const;
export const DiscoveryEventTypeSchema = z.enum(DISCOVERY_EVENT_TYPES);
export type DiscoveryEventType = z.infer<typeof DiscoveryEventTypeSchema>;

const SafeIdSchema = z.string().regex(/^[a-z]{2,5}_[a-z2-7]{26}$/);
const SafeStateSchema = z.string().regex(/^[a-z_]{1,32}$/);

/** Payloads are flat maps of ids, states, revisions and counts. */
export const DiscoveryEventPayloadSchema = z
  .record(z.string().regex(/^[a-zA-Z]{1,32}$/), z.union([SafeIdSchema, SafeStateSchema, z.number().int().nonnegative(), z.null()]))
  .refine((payload) => Object.keys(payload).length <= 16, "too many payload keys");

export const DiscoveryEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  programmeId: ProgrammeIdSchema,
  type: DiscoveryEventTypeSchema,
  payload: DiscoveryEventPayloadSchema,
  at: z.iso.datetime(),
});
export type DiscoveryEvent = z.infer<typeof DiscoveryEventSchema>;

export const DISCOVERY_EVENT_PAGE_MAX = 200;

export const DiscoveryEventPageSchema = z.strictObject({
  items: z.array(DiscoveryEventSchema).max(DISCOVERY_EVENT_PAGE_MAX),
  /** The cursor to pass as `after` next time. */
  cursor: z.number().int().nonnegative(),
  /** True when `after` is older than the retained window: refetch everything. */
  gap: z.boolean(),
});
export type DiscoveryEventPage = z.infer<typeof DiscoveryEventPageSchema>;
