import { Cloud, Laptop, Server, type LucideIcon } from "lucide-react";
import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "../RabbitAvatar.js";
import { RABBIT_STATE_LABEL } from "../rabbit-format.js";

const KIND_ICON: Record<RabbitSummary["home"]["kind"], LucideIcon> = { matrix: Cloud, local: Laptop, ssh: Server };
const KIND_CAPTION: Record<RabbitSummary["home"]["kind"], string> = { matrix: "Cloud · always on", local: "Your computer", ssh: "SSH" };

interface Place { key: string; label: string; kind: RabbitSummary["home"]["kind"]; rabbits: RabbitSummary[] }

/** Groups rabbits by the computer they live on, in first-seen order (The rabbit's computer first, as the gallery). */
function placesOf(rabbits: readonly RabbitSummary[]): Place[] {
  const places = new Map<string, Place>();
  for (const rabbit of rabbits) {
    const key = `${rabbit.home.kind}:${rabbit.home.computerId ?? rabbit.home.label}`;
    const place = places.get(key) ?? { key, label: rabbit.home.label, kind: rabbit.home.kind, rabbits: [] };
    place.rabbits.push(rabbit);
    places.set(key, place);
  }
  return [...places.values()];
}

/** "Offline 12 min" from the longest-gone rabbit on the computer; "Asleep" when it reports sleeping. */
function offlineCaption(rabbits: readonly RabbitSummary[], now: Date): string {
  if (rabbits.some((rabbit) => rabbit.status.asleep)) return "Asleep";
  const since = rabbits.map((rabbit) => rabbit.status.offlineSince).filter((value): value is string => Boolean(value)).map(Date.parse);
  if (since.length === 0) return "Offline";
  const minutes = Math.max(1, Math.round((now.getTime() - Math.min(...since)) / 60_000));
  if (minutes < 60) return `Offline ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `Offline ${hours} h` : `Offline ${Math.floor(hours / 24)} d`;
}

/**
 * R.9 World (live Figma 3157:105679): computers as places, each with the rabbits that live there and what they are
 * doing. Read-only: a place is offline when its rabbits report it offline; a rabbit opens its profile.
 */
export function WorldView({ rabbits, now = new Date(), onOpen, onBack }: {
  rabbits: readonly RabbitSummary[];
  /** The clock offline ages read from; the gallery refresh re-renders it. */
  now?: Date;
  onOpen: (rabbit: RabbitSummary) => void;
  onBack: () => void;
}) {
  const places = placesOf(rabbits);
  return (
    <div className="matrix-rabbit-world">
      <header className="matrix-rabbits-header">
        <button type="button" className="matrix-rabbit-back" onClick={onBack}>Back</button>
        <h1>World</h1>
        <span className="matrix-rabbits-count">Live · where your rabbits are working</span>
      </header>
      {places.length === 0 ? <p className="matrix-rabbit-empty-line">No rabbits yet.</p> : (
        <div className="matrix-rabbit-world-map">
          {places.map((place) => {
            const Icon = KIND_ICON[place.kind];
            const offline = place.rabbits.every((rabbit) => rabbit.status.state === "offline");
            return (
              <section key={place.key} className="matrix-rabbit-world-place" aria-label={place.label} data-offline={offline ? "" : undefined}>
                <header>
                  <Icon aria-hidden="true" size={16} />
                  <h2>{place.label}</h2>
                  <span className="matrix-rabbit-world-dot" aria-hidden="true" />
                </header>
                <p className="matrix-rabbit-caption">{offline ? offlineCaption(place.rabbits, now) : KIND_CAPTION[place.kind]}</p>
                <ul>
                  {place.rabbits.map((rabbit) => (
                    <li key={rabbit.rabbitId}>
                      <button type="button" onClick={() => onOpen(rabbit)}>
                        <RabbitAvatar look={rabbit.look} size={40} />
                        <span className="matrix-rabbit-world-name">{rabbit.name}</span>
                        <span className="matrix-rabbit-caption">{RABBIT_STATE_LABEL[rabbit.status.state].toLowerCase()}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
