import type { ProviderUsage } from "./provider-settings.js";

/**
 * How an account's V3 usage reads, shared by the desktop Accounts page and the
 * phones' Usage screens so every surface says the same thing.
 */
export function money(microusd: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(microusd / 1_000_000);
}

export function shortDate(value: string | null): string | null {
  if (value === null) return null;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(value));
}

export function titleCase(value: string): string {
  return value.split("_").map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`).join(" ");
}

export function usageLines(usage: ProviderUsage): { primary: string; secondary: string | null; stale: boolean } {
  if (usage.kind === "managed_credit") {
    return {
      primary: `${money(usage.remainingMicrousd, usage.currency)} remaining`,
      secondary: `${money(usage.usedMicrousd, usage.currency)} used of ${money(usage.limitMicrousd, usage.currency)}`,
      stale: usage.state === "stale",
    };
  }
  if (usage.kind === "metered_api") {
    const balance = usage.providerBalance === null
      ? null
      : `${money(usage.providerBalance.remainingMicrousd, usage.currency)} provider balance`;
    return {
      primary: `${money(usage.observedUsageMicrousd, usage.currency)} observed`,
      secondary: balance,
      stale: usage.state === "stale" || usage.providerBalance?.state === "stale",
    };
  }
  if (usage.kind === "subscription_allowance") {
    return {
      primary: `${Math.round((10000 - usage.usedBasisPoints) / 100)}% left`,
      secondary: usage.resetsAt === null ? null : `Resets ${shortDate(usage.resetsAt)}`,
      stale: usage.state === "stale",
    };
  }
  return {
    primary: "Usage unavailable",
    secondary: titleCase(usage.reason),
    stale: false,
  };
}
