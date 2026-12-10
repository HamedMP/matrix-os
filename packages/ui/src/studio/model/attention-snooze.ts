/**
 * Snooze presets (Figma 97.9; attention-shelves spec: presets resolve on the client, the server stores the time).
 * Local time. "Tonight 18:00" is offered only while 18:00 is still ahead; "Next week" is the coming Monday at 9:00.
 */
export interface SnoozePreset { id: string; label: string; until: string | "until-reply" }

const HOUR_MS = 3_600_000;

function at(base: Date, dayOffset: number, hour: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, hour, 0, 0, 0);
}

export function snoozePresets(nowMs: number): SnoozePreset[] {
  const now = new Date(nowMs);
  const tonight = at(now, 0, 18);
  // Days until the next Monday (getDay: 0 Sunday … 6 Saturday); on a Monday, a week ahead.
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  return [
    { id: "hour", label: "1 hour", until: new Date(nowMs + HOUR_MS).toISOString() },
    ...(tonight.getTime() > nowMs ? [{ id: "tonight", label: "Tonight 18:00", until: tonight.toISOString() }] : []),
    { id: "tomorrow", label: "Tomorrow 9:00", until: at(now, 1, 9).toISOString() },
    { id: "next-week", label: "Next week", until: at(now, toMonday, 9).toISOString() },
    { id: "until-reply", label: "Until it replies", until: "until-reply" },
  ];
}

/** "Snoozed until 18:00" / "Snoozed until it replies", for the toast. Never names the item. */
export function snoozedMessage(until: string | "until-reply", nowMs: number): string {
  if (until === "until-reply") return "Snoozed until it replies";
  const date = new Date(until);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay = new Date(nowMs).toDateString() === date.toDateString();
  return sameDay ? `Snoozed until ${time}` : `Snoozed until ${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
}
