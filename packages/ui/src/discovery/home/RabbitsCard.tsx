import type { ProgrammeRabbit, ProgrammeRabbitRole } from "@matrix-os/contracts/discovery";
import { BUILTIN_PROGRAMME_RABBITS } from "@matrix-os/contracts/discovery";
import { StatusPill } from "../primitives/StatusPill.js";

export const RABBIT_ACTIVITY_STALE_MS = 2 * 60 * 1000;

function relative(at: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

function activityLine(rabbit: ProgrammeRabbit, now: number): { text: string; stale: boolean } {
  const role = BUILTIN_PROGRAMME_RABBITS[rabbit.role].title;
  if (rabbit.hatch === "pending") return { text: `${role} · hatching`, stale: false };
  if (rabbit.hatch === "failed") return { text: `${role} · hatch failed, using the built-in ${rabbit.name}`, stale: false };
  // Idle: the role alone; the Idle pill already says it is waiting.
  if (!rabbit.activity) return { text: role, stale: false };
  const stale = now - Date.parse(rabbit.activity.at) > RABBIT_ACTIVITY_STALE_MS;
  return { text: `${role} · ${rabbit.activity.text} · ${relative(rabbit.activity.at, now)}`, stale };
}

/** Rabbits on this programme. swarm-stub: RabbitAvatar from WS-6 (initial disc until mascots land). */
export function RabbitsCard({ rabbits, now, onRetryHatch }: { rabbits: ProgrammeRabbit[]; now: number; onRetryHatch: (role: ProgrammeRabbitRole) => void }) {
  return (
    <section className="mdisc-card mdisc-rabbits" aria-labelledby="mdisc-rabbits-title">
      <header className="mdisc-card-head"><h3 id="mdisc-rabbits-title">Rabbits on this programme</h3></header>
      <ul>
        {rabbits.map((rabbit) => {
          const line = activityLine(rabbit, now);
          return (
            <li key={rabbit.role} className="mdisc-rabbit">
              <span className={`mdisc-avatar mdisc-avatar-${rabbit.role}`} aria-hidden="true">{rabbit.name.slice(0, 1)}</span>
              <span className="mdisc-rabbit-text">
                <strong>{rabbit.name}</strong>
                <span className={line.stale ? "mdisc-muted mdisc-stale" : "mdisc-muted"}>{line.text}{line.stale ? " · stale" : ""}</span>
              </span>
              {rabbit.hatch === "failed" ? (
                <button type="button" className="mdisc-button" onClick={() => onRetryHatch(rabbit.role)}>Retry hatch</button>
              ) : rabbit.status === "working" ? (
                <StatusPill tone="warning">Working</StatusPill>
              ) : rabbit.status === "needs_you" ? (
                <StatusPill tone="danger">Needs you</StatusPill>
              ) : (
                <StatusPill tone="neutral">Idle</StatusPill>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
