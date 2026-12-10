import type { NotificationPreferences } from "@matrix-os/contracts/notifications";

/**
 * 17.1 Settings · Notifications as the owner's NotificationPreferences. Figma's four "When to notify"
 * rows and the Phone/Sound rows map onto the gateway document; every change returns a full document
 * (PUT is a full replacement against the revision that was read).
 */
export type NotifyKey = "needsYou" | "finishes" | "fails" | "phone" | "sound";

export interface NotifyView {
  needsYou: boolean;
  finishes: boolean;
  fails: boolean;
  phone: boolean;
  phoneCaption: string;
  sound: boolean;
}

export function notifyView(prefs: NotificationPreferences): NotifyView {
  const minutes = Math.round(prefs.phone.awayAfterSeconds / 60);
  return {
    needsYou: prefs.events.approval && prefs.events.question,
    finishes: prefs.events.replyFinished,
    fails: prefs.events.runFailed,
    phone: prefs.phone.mode !== "never",
    phoneCaption: prefs.phone.mode === "always" ? "Push to phone right away." : `Push to phone after ${minutes} min idle.`,
    sound: prefs.content.sound,
  };
}

export function applyNotify(prefs: NotificationPreferences, key: NotifyKey, on: boolean): NotificationPreferences {
  switch (key) {
    case "needsYou": return { ...prefs, events: { ...prefs.events, approval: on, question: on } };
    case "finishes": return { ...prefs, events: { ...prefs.events, replyFinished: on } };
    case "fails": return { ...prefs, events: { ...prefs.events, runFailed: on } };
    case "phone": return { ...prefs, phone: { ...prefs.phone, mode: on ? (prefs.phone.mode === "always" ? "always" : "when_away") : "never" } };
    case "sound": return { ...prefs, content: { ...prefs.content, sound: on } };
  }
}

/** Phone idle delay choices the gateway accepts (seconds). */
export const AWAY_CHOICES = [60, 180, 300, 600, 900] as const;

export function withAwayAfter(prefs: NotificationPreferences, seconds: (typeof AWAY_CHOICES)[number]): NotificationPreferences {
  return { ...prefs, phone: { ...prefs.phone, mode: "when_away", awayAfterSeconds: seconds } };
}
