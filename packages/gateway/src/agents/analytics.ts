/**
 * Spec 2782 product events. Properties are enums, counts and booleans only: never
 * prompt, task, command or path text, names or ids. A failing sink never fails the
 * operation it describes.
 */
export type AgentsAnalyticsEvent =
  | "agents_spawned"
  | "agents_approval_decided"
  | "agents_race_created"
  | "agents_race_picked"
  | "agents_watchdog_stall"
  | "agents_wait_cycle";

export type AgentsAnalyticsProperties = Record<string, string | number | boolean>;
export type AgentsAnalytics = (event: AgentsAnalyticsEvent, properties: AgentsAnalyticsProperties) => void;

export function safeAnalytics(sink: AgentsAnalytics | undefined): AgentsAnalytics {
  return (event, properties) => {
    if (!sink) return;
    try {
      sink(event, properties);
    } catch (error: unknown) {
      console.warn("[agents] analytics capture failed:", error instanceof Error ? error.name : "unknown_error");
    }
  };
}
