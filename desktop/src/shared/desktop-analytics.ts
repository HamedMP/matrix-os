import { z } from "zod/v4";
import { CanonicalProviderDriverKindSchema } from "@matrix-os/contracts";
import { SafeVoiceErrorCodeSchema, VoiceEndReasonSchema } from "@matrix-os/contracts/voice-session";
import { InboxKindSchema } from "@matrix-os/contracts/agents-orchestration";

const PropertyFreeDesktopEventSchema = z.object({
  name: z.enum([
    "desktop_application_opened",
    "desktop_application_quit_requested",
    "desktop_auth_completed",
    "desktop_sign_out",
    "desktop_identity_reset",
    "desktop_support_identity_unavailable",
    "desktop_support_opened",
    "desktop_support_closed",
    "desktop_support_send_attempted",
    "desktop_support_send_succeeded",
    "desktop_app_creation_started",
    "desktop_shown",
    "desktop_icon_moved",
    "desktop_icon_removed",
  ]),
}).strict();

export const DesktopAppKindSchema = z.enum([
  "chat",
  "terminal",
  "files",
  "editor",
  "vscode",
  "settings",
  "plugins",
  "browser",
  "notes",
  "whiteboard",
  "installed_app",
  "coding_agent",
]);

const AppLifecycleDesktopEventSchema = z.object({
  name: z.enum([
    "desktop_app_opened",
    "desktop_app_focused",
    "desktop_app_minimized",
    "desktop_app_closed",
  ]),
  appKind: DesktopAppKindSchema.optional(),
}).strict();

const LauncherDesktopEventSchema = z.object({
  name: z.literal("desktop_launcher_toggled"),
  open: z.boolean(),
}).strict();

const SupportSendFailureEventSchema = z.object({
  name: z.literal("desktop_support_send_failed"),
  failureKind: z.enum(["client", "server", "network", "unknown"]),
}).strict();

const ChatSendEventSchema = z.object({
  name: z.literal("desktop_chat_message_send_attempted"),
  chatScope: z.enum(["global", "project"]),
  hasAttachments: z.boolean(),
}).strict();

const ChatRoutingFields = {
  harness: CanonicalProviderDriverKindSchema,
  modelProvider: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/),
  model: z.string().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9_.:@/-]*$/),
} as const;

const ChatSendSucceededEventSchema = z.object({
  name: z.literal("desktop_chat_message_send_succeeded"),
  chatScope: z.enum(["global", "project"]),
  hasAttachments: z.boolean(),
  ...ChatRoutingFields,
}).strict();

const ChatSendFailureEventSchema = z.object({
  name: z.literal("desktop_chat_message_send_failed"),
  chatScope: z.enum(["global", "project"]),
  hasAttachments: z.boolean(),
  failureKind: z.enum(["client", "server", "network", "unknown"]),
}).strict();

const ChatResponseCompletedEventSchema = z.object({
  name: z.literal("desktop_chat_response_completed"),
  chatScope: z.enum(["global", "project"]),
  ...ChatRoutingFields,
  responseCharacterCount: z.number().int().min(0).max(1_000_000),
}).strict();

// WS-14 voice (spec 2791): the same names and snake_case properties Web sends, so one
// PostHog insight covers both. Enums, booleans and bounded numbers only: no ids, audio or words.
const VoiceDesktopEventSchema = z.discriminatedUnion("name", [
  z.object({ name: z.literal("voice_session_started"), surface: z.enum(["electron_desktop", "electron_studio"]), mode: z.enum(["hands_free", "push_to_talk"]), interview: z.boolean() }).strict(),
  z.object({ name: z.literal("voice_session_ended"), reason: VoiceEndReasonSchema, duration_bucket: z.enum(["under_30s", "under_2m", "under_10m", "10m_plus"]) }).strict(),
  z.object({ name: z.literal("voice_barge_in"), stop_latency_ms: z.number().int().min(0).max(10_000) }).strict(),
  z.object({ name: z.literal("voice_error"), code: z.union([SafeVoiceErrorCodeSchema, z.enum(["update_required", "offline"])]) }).strict(),
]);
type VoiceDesktopEvent = z.infer<typeof VoiceDesktopEventSchema>;

/** A talk controller `track(event, properties)` call as a Desktop detail, or null when it is not an allowed voice event. */
export function desktopVoiceEvent(event: string, properties: Record<string, unknown>): VoiceDesktopEvent | null {
  const parsed = VoiceDesktopEventSchema.safeParse({ ...properties, name: event });
  return parsed.success ? parsed.data : null;
}

/** PostHog properties for a voice detail: already snake_case and allowlisted. */
export function voiceAnalyticsProperties(detail: VoiceDesktopEvent): Record<string, string | number | boolean> {
  const { name: _name, ...properties } = detail;
  return properties;
}

export function isVoiceDesktopEvent(detail: { name: string }): detail is VoiceDesktopEvent {
  return detail.name.startsWith("voice_");
}
// WS-4 Agents inbox (spec 2782): enums and numbers only, never titles, previews or ids.
const AgentsInboxOpenedEventSchema = z.object({
  name: z.literal("agents_inbox_opened"),
  surface: z.literal("electron_desktop"),
}).strict();
const AgentsInboxActionEventSchema = z.object({
  name: z.literal("agents_inbox_action"),
  surface: z.literal("electron_desktop"),
  kind: InboxKindSchema,
  action: z.enum(["dismiss", "snooze", "reopen", "resolve", "nudge", "interrupt"]),
  latency_ms: z.number().int().min(0).max(60_000),
}).strict();

export const DesktopAnalyticsDetailSchema = z.union([
  VoiceDesktopEventSchema,
  PropertyFreeDesktopEventSchema,
  AppLifecycleDesktopEventSchema,
  LauncherDesktopEventSchema,
  SupportSendFailureEventSchema,
  ChatSendEventSchema,
  ChatSendSucceededEventSchema,
  ChatSendFailureEventSchema,
  ChatResponseCompletedEventSchema,
  AgentsInboxOpenedEventSchema,
  AgentsInboxActionEventSchema,
]);

export type DesktopAnalyticsDetail = z.infer<typeof DesktopAnalyticsDetailSchema>;
export type DesktopAppKind = z.infer<typeof DesktopAppKindSchema>;
