import { useEffect, useState } from "react";
import { CalendarDays, Clock, CreditCard, Users, X } from "lucide-react";
import type { BrainEntity, BrainEntityKind } from "@matrix-os/contracts/brain";
import type { OnboardingClient } from "./onboarding-client.js";

const GROUPS: ReadonlyArray<{ kind: BrainEntityKind; title: string; Icon: typeof Users }> = [
  { kind: "person", title: "People you write to", Icon: Users },
  { kind: "subscription", title: "Subscriptions", Icon: CreditCard },
  { kind: "important_date", title: "Dates", Icon: CalendarDays },
  { kind: "recurring", title: "Recurring", Icon: Clock },
];

const CADENCE: Record<string, string> = { weekly: " a week", monthly: " a month", yearly: " a year", unknown: "" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** One formatter per currency (ISO codes; bounded, so the cache cannot grow without limit). */
const FORMATTERS = new Map<string, Intl.NumberFormat>();
function currencyFormat(currency: string): Intl.NumberFormat {
  let format = FORMATTERS.get(currency);
  if (!format) {
    if (FORMATTERS.size >= 32) FORMATTERS.clear();
    format = new Intl.NumberFormat("en", { style: "currency", currency });
    FORMATTERS.set(currency, format);
  }
  return format;
}

export function learnedLabel(entity: BrainEntity): string {
  if (entity.kind === "person") return entity.data.name;
  if (entity.kind === "subscription") return entity.data.name;
  if (entity.kind === "important_date") return entity.data.label;
  return entity.data.title;
}

export function learnedDetail(entity: BrainEntity): string | null {
  if (entity.kind === "subscription") {
    const { amountMinor, currency, cadence } = entity.data;
    if (amountMinor === null || !currency) return null;
    const format = currencyFormat(currency);
    // Minor units follow the currency (JPY has none, most have two).
    const amount = format.format(amountMinor / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
    return `${amount}${CADENCE[cadence] ?? ""}`;
  }
  if (entity.kind === "important_date") return `${entity.data.day} ${MONTHS[entity.data.month - 1]}`;
  if (entity.kind === "person") return entity.data.email;
  return entity.data.cadence === "weekly" ? "Every week" : null;
}

/** Loads the candidates on entry or retry; Remove waits for server confirmation. */
export function useLearnedEntities(client: OnboardingClient) {
  const [entities, setEntities] = useState<BrainEntity[]>([]);
  const [error, setError] = useState<"load" | "dismiss" | null>(null);
  const [loading, setLoading] = useState(true);
  const [dismissing, setDismissing] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setEntities([]);
    setLoading(true);
    setError(null);
    client.learnedEntities()
      .then((list) => { if (!cancelled) setEntities(list); })
      .catch((caught: unknown) => {
        console.warn("[brain] learned entities failed:", caught instanceof Error ? caught.name : typeof caught);
        if (!cancelled) setError("load");
      }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [client, loadAttempt]);
  const retry = () => {
    setLoading(true);
    setLoadAttempt(attempt => attempt + 1);
  };
  const dismiss = async (entity: BrainEntity) => {
    if (dismissing) return;
    setDismissing(true);
    try {
      setError(null);
      await client.dismissEntity(entity.id, entity.revision);
      setEntities((current) => current.filter((item) => item.id !== entity.id));
    } catch (caught: unknown) {
      console.warn("[brain] dismiss failed:", caught instanceof Error ? caught.name : typeof caught);
      setError("dismiss");
    } finally {
      setDismissing(false);
    }
  };
  return { entities, error, loading, dismissing, dismiss, retry };
}

/** C5's source groups: what Brain found in connected sources, each removable before "Looks right". */
export function LearnedSources({ entities, dismissFailed, busy, onDismiss }: {
  entities: readonly BrainEntity[];
  dismissFailed: boolean;
  busy: boolean;
  onDismiss(entity: BrainEntity): void;
}) {
  const groups = GROUPS.map((group) => ({ ...group, items: entities.filter((entity) => entity.kind === group.kind) })).filter((group) => group.items.length > 0);
  if (groups.length === 0 && !dismissFailed) return null;
  return (
    <>
      {dismissFailed && <p className="her-subtitle" role="status">Couldn't remove that item. Try again before confirming.</p>}
      {groups.map((group) => (
        <section key={group.kind} className="her-card her-review-card" aria-label={group.title}>
          <header><span className="her-review-icon"><group.Icon size={15} aria-hidden="true" /></span><h2>{group.title}</h2><span className="her-review-count">{group.items.length}</span></header>
          <ul className="her-noted her-noted--review her-chips">
            {group.items.map((entity) => {
              const extra = learnedDetail(entity);
              return (
                <li key={entity.id} className="her-chip">
                  <span>{learnedLabel(entity)}{extra ? <span className="her-chip__detail">{extra}</span> : null}</span>
                  <button type="button" className="her-chip__remove" aria-label={`Remove ${learnedLabel(entity)}`} disabled={busy} onClick={() => onDismiss(entity)}>
                    <X size={12} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
