/**
 * Spec 2789 §9: invite codes are never sent to analytics. PostHog `before_send` hook that replaces the
 * segment after `/join/` in every URL-like event property with `:code`.
 */
const JOIN_CODE = /\/join\/[0-9A-Za-z]{22}/g;
const URL_PROPERTIES = ["$current_url", "$pathname", "$referrer", "$initial_current_url", "$initial_pathname", "$initial_referrer", "$prev_pageview_pathname"] as const;

export function redactJoinCode(value: string): string {
  return value.replace(JOIN_CODE, "/join/:code");
}

export function redactJoinCodesBeforeSend<T extends { properties?: Record<string, unknown>; $set?: Record<string, unknown>; $set_once?: Record<string, unknown> } | null>(event: T): T {
  if (!event) return event;
  for (const bag of [event.properties, event.$set, event.$set_once]) {
    if (!bag) continue;
    for (const key of URL_PROPERTIES) {
      const value = bag[key];
      if (typeof value === "string") bag[key] = redactJoinCode(value);
    }
  }
  return event;
}
