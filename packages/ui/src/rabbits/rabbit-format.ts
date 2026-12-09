import { RABBIT_CHARACTER_BEGIN, RABBIT_CHARACTER_END, type RabbitState, type RabbitStatus, type RabbitSummary } from "@matrix-os/contracts/rabbits";

/** The compiled character for display: the block's marker lines are plumbing, not something the owner reads. */
export function characterPreview(block: string): string {
  return block.split("\n").filter((line) => line.trim() !== RABBIT_CHARACTER_BEGIN && line.trim() !== RABBIT_CHARACTER_END).join("\n");
}

/** FR-17 copy; status is always also text, never colour alone. */
export const RABBIT_STATE_LABEL: Record<RabbitState, string> = {
  hatching: "Hatching",
  working: "Working",
  needs_you: "Needs you",
  paused: "Paused",
  offline: "Computer offline",
  idle: "Idle",
  error: "Error",
};

export function rabbitStatusDetail(status: RabbitStatus, now: Date): string | null {
  if (status.state === "paused" && status.pausedUntil) {
    return `Paused until ${new Date(status.pausedUntil).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}`;
  }
  if (status.state === "offline") {
    const label = status.computerLabel ?? "Its computer";
    if (status.asleep) return `${label} is asleep`;
    if (!status.offlineSince) return `${label} stopped responding`;
    const minutes = Math.max(1, Math.round((now.getTime() - Date.parse(status.offlineSince)) / 60_000));
    return `${label} stopped responding ${minutes} min ago`;
  }
  return null;
}

/** FR-2 "Today": unknown spend is an em dash, never "$0.00". */
export function formatRabbitToday(today: RabbitSummary["today"]): string {
  switch (today.kind) {
    case "usd":
      return `$${(today.microUsd / 1_000_000).toFixed(2)}`;
    case "paid_through":
      return `Paid through ${today.account}`;
    case "unknown":
      return "—";
    default: {
      const unreachable: never = today;
      return unreachable;
    }
  }
}

export function rabbitRoleLine(rabbit: Pick<RabbitSummary, "career" | "home">): string {
  return `${rabbit.career} · ${rabbit.home.label}`;
}
