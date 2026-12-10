import {
  LOW_CREDIT_FLOOR_MICROUSD,
  LOW_CREDIT_FRACTION,
  type CreditState,
} from "@matrix-os/contracts/growth";

/**
 * 81.8 derivations (spec 2793 R-CR-5, R-CR-6). swarm-stub: moves to
 * `@matrix-os/client` derivations with WS-2, so every surface (Native Mobile
 * included) shares them.
 */
export function formatUsd(microusd: number): string {
  return `$${(microusd / 1_000_000).toFixed(2)}`;
}

/** The larger of $1.00 and 15 % of the promotional credit granted. */
export function lowCreditThreshold(state: CreditState): number {
  return Math.max(LOW_CREDIT_FLOOR_MICROUSD, Math.round(state.promotionalGrantedMicrousd * LOW_CREDIT_FRACTION));
}

export function isLowRead(state: CreditState): boolean {
  return state.promotionalGrantedMicrousd > 0 && state.addonRemainingMicrousd === 0
    && state.promotionalRemainingMicrousd < lowCreditThreshold(state);
}

/**
 * Coyote time: the banner shows only after two consecutive low reads at least
 * 5 s apart, so a settling hold never flashes it. After a dismiss it stays
 * hidden until the balance falls a further 50 %.
 */
export interface CreditBannerMemory {
  firstLowAt?: number;
  dismissedAtMicrousd?: number;
}

export function deriveCreditBanner(state: CreditState, memory: CreditBannerMemory, nowMs: number): {
  show: boolean;
  memory: CreditBannerMemory;
  label: string;
} {
  const label = `Starter credit low · ${formatUsd(state.promotionalRemainingMicrousd)} left`;
  if (!isLowRead(state)) return { show: false, memory: { dismissedAtMicrousd: memory.dismissedAtMicrousd }, label };
  const firstLowAt = memory.firstLowAt ?? nowMs;
  const confirmed = nowMs - firstLowAt >= 5_000;
  const dismissed = memory.dismissedAtMicrousd !== undefined
    && state.promotionalRemainingMicrousd > memory.dismissedAtMicrousd / 2;
  return { show: confirmed && !dismissed, memory: { ...memory, firstLowAt }, label };
}

export function isDailyLimitReached(state: CreditState): boolean {
  return state.dailyCapMicrousd !== null && state.spentTodayMicrousd >= state.dailyCapMicrousd;
}

/** "Resets at 00:00 · in 5 h 12 min", in the viewer's local time. */
export function describeReset(resetAt: string, nowMs: number, locale?: string): string {
  const reset = new Date(resetAt);
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false }).format(reset);
  const minutes = Math.max(0, Math.ceil((reset.getTime() - nowMs) / 60_000));
  const hours = Math.floor(minutes / 60);
  return `Resets at ${clock} · in ${hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`}`;
}
