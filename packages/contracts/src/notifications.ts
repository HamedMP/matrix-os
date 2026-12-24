import { z } from "zod/v4";
import { AgentThreadIdSchema } from "#agent-thread-contracts";
import { CanonicalChatIdSchema } from "#canonical-chat";
import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "#contract-primitives";

export const NotificationBadgeSchema = z.number().int().nonnegative();
export const NotificationRuntimeIdentitySchema = z.object({
  handle: MatrixComputerHandleSchema,
  runtimeSlot: MatrixComputerRuntimeSlotSchema.optional(),
});
export const NotificationOpenPageSchema = NotificationRuntimeIdentitySchema.extend({
  notifications: z.array(z.object({ id: z.uuid() }).strict()).max(100),
  nextCursor: z.string().min(1).max(200).nullable(),
  badge: NotificationBadgeSchema,
}).strict();
export const MAX_NOTIFICATION_DISMISS_IDS = 20;
export const NotificationDismissDataSchema = NotificationRuntimeIdentitySchema.extend({
  v: z.literal(1),
  type: z.literal("dismiss"),
  notificationIds: z.array(z.uuid()).min(1).max(MAX_NOTIFICATION_DISMISS_IDS),
  badge: NotificationBadgeSchema,
}).strict();

/** Full replacement; revision is the base revision on PUT and the committed revision on GET. */
export const NotificationPreferencesSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  events: z.object({
    approval: z.boolean(),
    question: z.boolean(),
    replyFinished: z.boolean(),
    runFailed: z.boolean(),
    minReplySeconds: z.union([z.literal(0), z.literal(10), z.literal(30), z.literal(60), z.literal(300)]),
  }).strict(),
  phone: z.object({
    mode: z.enum(["when_away", "always", "never"]),
    awayAfterSeconds: z.union([z.literal(60), z.literal(180), z.literal(300), z.literal(600), z.literal(900)]),
    replyDelaySeconds: z.union([z.literal(0), z.literal(30), z.literal(60), z.literal(120), z.literal(300)]),
  }).strict(),
  content: z.object({
    showPreview: z.boolean(),
    sound: z.boolean(),
    timeSensitive: z.boolean(),
  }).strict(),
}).strict();

export type NotificationPreferences = z.infer<typeof NotificationPreferencesSchema>;

export const DEFAULT_NOTIFICATION_PREFERENCES: Readonly<NotificationPreferences> = Object.freeze({
  version: 1,
  revision: 0,
  events: Object.freeze({ approval: true, question: true, replyFinished: true, runFailed: true, minReplySeconds: 10 }),
  phone: Object.freeze({ mode: "when_away", awayAfterSeconds: 180, replyDelaySeconds: 60 }),
  content: Object.freeze({ showPreview: false, sound: true, timeSensitive: false }),
});

export const CodingAgentAttentionNotificationKindSchema = z.enum(["approval", "input", "failed", "completed"]);

export const CodingAgentNotificationPreferencesSchema = z.object({
  attentionPush: z.object({
    approval: z.boolean(),
    input: z.boolean(),
    failed: z.boolean(),
    completed: z.boolean().default(true),
  }).strict(),
}).strict();

/** Intentional field patch; omitted switches must retain their current values. */
export const CodingAgentNotificationPreferencesUpdateSchema = z.object({
  attentionPush: z.object({
    approval: z.boolean().optional(), input: z.boolean().optional(),
    failed: z.boolean().optional(), completed: z.boolean().optional(),
  }).strict().refine(patch => Object.values(patch).some(value => value !== undefined), "At least one switch is required"),
}).strict();

export type CodingAgentAttentionNotificationKind =
  z.infer<typeof CodingAgentAttentionNotificationKindSchema>;
export type CodingAgentNotificationPreferences =
  z.infer<typeof CodingAgentNotificationPreferencesSchema>;
export type CodingAgentNotificationPreferencesUpdate =
  z.infer<typeof CodingAgentNotificationPreferencesUpdateSchema>;

export const NOTIFICATION_HEARTBEAT_MS = 25_000;
export const NOTIFICATION_PRESENCE_TTL_MS = 60_000;
export const MAX_NOTIFICATION_FRAME_BYTES = 4096;

export const NotificationDeviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
export const NotificationSurfaceSchema = z.enum(["electron", "web", "mobile"]);
export const NotificationDevicePermissionSchema = z.enum(["granted", "denied", "default"]);
const NotificationIdSchema = z.uuid();
const DeviceLabelSchema = z.string().trim().min(1).max(60).regex(/^[^\x00-\x1f\x7f]+$/u);
const AppVersionSchema = z.string().max(40).regex(/^[^\x00-\x1f\x7f]*$/u);

export const NotificationDeviceSchema = z.object({
  deviceId: NotificationDeviceIdSchema,
  surface: NotificationSurfaceSchema,
  label: DeviceLabelSchema,
  enabled: z.boolean(),
  permission: NotificationDevicePermissionSchema,
  appVersion: AppVersionSchema.nullable(),
  lastSeenAt: z.iso.datetime(),
}).strict();

export const NotificationDevicePatchSchema = z.object({
  enabled: z.boolean().optional(),
  label: DeviceLabelSchema.optional(),
}).strict().refine(patch => patch.enabled !== undefined || patch.label !== undefined, "At least one device setting is required");

export const NotificationPreferencesResponseSchema = z.object({ preferences: NotificationPreferencesSchema }).strict();
export const NotificationDevicesResponseSchema = z.object({ devices: z.array(NotificationDeviceSchema).max(32) }).strict();
export const NotificationDeviceResponseSchema = z.object({ device: NotificationDeviceSchema }).strict();
export const NotificationPreferencesWriteResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("saved"), preferences: NotificationPreferencesSchema }).strict(),
  z.object({ status: z.literal("conflict") }).strict(),
]);
export const NotificationTestRequestSchema = z.object({ deviceId: NotificationDeviceIdSchema }).strict();
export const NotificationTestResultSchema = z.discriminatedUnion("delivered", [
  z.object({ delivered: z.literal(true), channel: z.enum(["electron", "web"]) }).strict(),
  z.object({ delivered: z.literal(false), channel: z.null() }).strict(),
]);
export const NOTIFICATION_TEST_COPY = Object.freeze({ title: "Matrix OS", body: "This is a test notification." });
export type NotificationTestResult = z.infer<typeof NotificationTestResultSchema>;

export const NotificationPresenceFrameSchema = z.object({
  type: z.literal("presence"),
  attended: z.boolean(),
  idleMs: z.number().int().min(0).max(86_400_000),
  visible: z.boolean(),
  focused: z.boolean(),
  locked: z.boolean().optional(),
  viewingChatId: CanonicalChatIdSchema.nullable(),
  runActiveInView: z.boolean(),
}).strict();

export const NotificationClientFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), surface: NotificationSurfaceSchema, deviceId: NotificationDeviceIdSchema,
    appVersion: AppVersionSchema, permission: NotificationDevicePermissionSchema }).strict(),
  NotificationPresenceFrameSchema,
  z.object({ type: z.literal("ack"), id: NotificationIdSchema,
    outcome: z.enum(["displayed", "inline", "unavailable"]) }).strict(),
  z.object({ type: z.literal("clicked"), id: NotificationIdSchema }).strict(),
  z.object({ type: z.literal("ping") }).strict(),
]);

export const NotificationViewSchema = z.object({
  id: NotificationIdSchema,
  kind: z.enum(["reply_finished", "run_failed", "approval", "question", "guardian_tip"]),
  title: z.string().max(80),
  body: z.string().max(180).optional(),
  target: z.discriminatedUnion("type", [
    z.object({ type: z.literal("chat"), chatId: CanonicalChatIdSchema }).strict(),
    z.object({ type: z.literal("thread"), threadId: AgentThreadIdSchema }).strict(),
  ]),
  urgency: z.enum(["normal", "high"]),
  expiresAt: z.iso.datetime().optional(),
}).strict();

export const NotificationServerFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }).strict(),
  z.object({ type: z.literal("show"), notification: NotificationViewSchema }).strict(),
  z.object({ type: z.literal("test"), id: NotificationIdSchema }).strict(),
  z.object({ type: z.literal("resolve"), ids: z.array(NotificationIdSchema).max(50) }).strict(),
  z.object({ type: z.literal("badge"), count: NotificationBadgeSchema.max(9_999) }).strict(),
  z.object({ type: z.literal("pong") }).strict(),
  z.object({ type: z.literal("closing") }).strict(),
]);

export type NotificationDevice = z.infer<typeof NotificationDeviceSchema>;
export type NotificationDevicePatch = z.infer<typeof NotificationDevicePatchSchema>;
export type NotificationSurface = z.infer<typeof NotificationSurfaceSchema>;
export type NotificationDevicePermission = z.infer<typeof NotificationDevicePermissionSchema>;
export type NotificationPresenceFrame = z.infer<typeof NotificationPresenceFrameSchema>;
export type NotificationClientFrame = z.infer<typeof NotificationClientFrameSchema>;
export type NotificationServerFrame = z.infer<typeof NotificationServerFrameSchema>;
export type NotificationView = z.infer<typeof NotificationViewSchema>;

export function isNotificationAttended(input: Pick<NotificationPresenceFrame, "idleMs" | "visible" | "focused" | "runActiveInView" | "locked">
  & { awayAfterSeconds: NotificationPreferences["phone"]["awayAfterSeconds"] }): boolean {
  if (input.locked) return false;
  const watchingRun = input.visible && input.focused && input.runActiveInView;
  return input.idleMs < (watchingRun ? 900 : input.awayAfterSeconds) * 1000;
}

export interface NotificationSettingsClient {
  getPreferences(signal: AbortSignal): Promise<NotificationPreferences>;
  putPreferences(signal: AbortSignal, preferences: NotificationPreferences): Promise<z.infer<typeof NotificationPreferencesWriteResultSchema>>;
  listDevices(signal: AbortSignal): Promise<NotificationDevice[]>;
  patchDevice(signal: AbortSignal, deviceId: string, patch: NotificationDevicePatch): Promise<NotificationDevice>;
  sendTest(signal: AbortSignal, deviceId: string): Promise<NotificationTestResult>;
}

export function createNotificationSettingsClient(request: (path: string, init: RequestInit) => Promise<Response>): NotificationSettingsClient {
  const root = "/api/notifications";
  async function send(path: string, signal: AbortSignal, method = "GET", data?: unknown) {
    return request(`${root}${path}`, { method, signal, cache: "no-store",
      ...(data === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }) });
  }
  async function read(response: Response): Promise<unknown> {
    if (!response.ok) throw new Error("Notification settings unavailable");
    return response.json();
  }
  return {
    async getPreferences(signal) {
      return NotificationPreferencesResponseSchema.parse(await read(await send("/preferences", signal))).preferences;
    },
    async putPreferences(signal, preferences) {
      const response = await send("/preferences", signal, "PUT", NotificationPreferencesSchema.parse(preferences));
      if (response.status === 409) return { status: "conflict" };
      return { status: "saved", ...NotificationPreferencesResponseSchema.parse(await read(response)) };
    },
    async listDevices(signal) {
      return NotificationDevicesResponseSchema.parse(await read(await send("/devices", signal))).devices;
    },
    async patchDevice(signal, deviceId, patch) {
      const path = `/devices/${NotificationDeviceIdSchema.parse(deviceId)}`;
      return NotificationDeviceResponseSchema.parse(await read(await send(path, signal, "PATCH", NotificationDevicePatchSchema.parse(patch)))).device;
    },
    async sendTest(signal, deviceId) {
      return NotificationTestResultSchema.parse(await read(await send("/test", signal, "POST", NotificationTestRequestSchema.parse({ deviceId }))));
    },
  };
}
