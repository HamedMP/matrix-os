import { z } from "zod";

export const AgentEvent = z.enum(["needs-you", "finished", "failed"]);
export type AgentEvent = z.infer<typeof AgentEvent>;

export const agentEvents: readonly AgentEvent[] = AgentEvent.options;

export const NotificationSound = z.enum(["chime", "ping", "pop", "tick", "low", "none"]);
export type NotificationSound = z.infer<typeof NotificationSound>;

export const notificationSounds: readonly NotificationSound[] = NotificationSound.options;

export const EventPreference = z.strictObject({
  enabled: z.boolean(),
  toast: z.boolean(),
  system: z.boolean(),
  sound: NotificationSound,
});
export type EventPreference = z.infer<typeof EventPreference>;

export const NotificationPreferences = z.strictObject({
  version: z.literal(1),
  doNotDisturb: z.boolean(),
  volume: z.number().min(0).max(1),
  events: z.strictObject({
    "needs-you": EventPreference,
    finished: EventPreference,
    failed: EventPreference,
  }),
});
export type NotificationPreferences = z.infer<typeof NotificationPreferences>;

export const defaultNotificationPreferences: NotificationPreferences = {
  version: 1,
  doNotDisturb: false,
  volume: 0.6,
  events: {
    "needs-you": { enabled: true, toast: true, system: true, sound: "chime" },
    finished: { enabled: true, toast: true, system: true, sound: "tick" },
    failed: { enabled: true, toast: true, system: true, sound: "low" },
  },
};

export const parseNotificationPreferences = (value: unknown): NotificationPreferences => {
  const parsed = NotificationPreferences.safeParse(value);
  return parsed.success ? parsed.data : defaultNotificationPreferences;
};

export const SystemNotification = z.strictObject({
  title: z.string().trim().min(1).max(120),
  body: z.string().max(240),
  tag: z
    .string()
    .max(64)
    .regex(/^[\w-]+$/),
});
export type SystemNotification = z.infer<typeof SystemNotification>;
