// Live Control on the owner's Mac (spec 2798): the renderer asks the trusted
// core to read and act on one app through the bundled helper. Only the main
// window may call these, and nothing here carries what a field contains.
import { LIVE_CONTROL_SCREEN_FAILURES, LiveControlCommandSchema, LiveControlElementSchema, LiveControlObservationSchema } from "@matrix-os/contracts/live-control";
import { z } from "zod/v4";

const Empty = z.strictObject({});
/** A running app, by process id. Chosen by the owner in the app picker, never by the model. */
const AppId = z.number().int().positive().max(2 ** 31 - 1);
const Failure = z.strictObject({ ok: z.literal(false), code: z.enum(LIVE_CONTROL_SCREEN_FAILURES) });

export const LiveControlMacAppSchema = z.strictObject({ id: AppId, name: z.string().min(1).max(120) });
export type LiveControlMacApp = z.infer<typeof LiveControlMacAppSchema>;

export const LIVE_CONTROL_INVOKE = {
  "live-control:mac-status": { request: Empty, response: z.strictObject({ supported: z.boolean(), accessibility: z.boolean() }) },
  "live-control:mac-apps": { request: Empty, response: z.strictObject({ apps: z.array(LiveControlMacAppSchema).max(60) }) },
  "live-control:mac-observe": {
    request: z.strictObject({ appId: AppId }),
    response: z.union([z.strictObject({ ok: z.literal(true), reading: LiveControlObservationSchema.extend({ title: z.string().min(1).max(180).optional() }).strict() }), Failure]),
  },
  "live-control:mac-execute": {
    request: z.strictObject({ appId: AppId, readingId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/), command: LiveControlCommandSchema, element: LiveControlElementSchema.optional() }),
    response: z.union([z.strictObject({ ok: z.literal(true) }), Failure]),
  },
  "live-control:mac-open-settings": { request: Empty, response: z.strictObject({ ok: z.literal(true) }) },
} as const;
