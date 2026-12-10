/**
 * Brain product events (spec X-5), sent through the composer's `gateway.productAnalytics` port.
 * Properties are enums, counts and booleans only: never ids, paths, titles or text.
 */
export type BrainAnalyticsEvent = "brain_capture_saved" | "brain_ask_answered" | "brain_onboarding_stage";
export type BrainAnalyticsProps = Readonly<Record<string, string | number | boolean>>;
export type BrainAnalytics = (event: BrainAnalyticsEvent, props: BrainAnalyticsProps) => void;

export const noBrainAnalytics: BrainAnalytics = () => undefined;

/** Analytics never affect the request: a failing sink is logged and ignored. */
export function safeBrainAnalytics(sink: () => ((event: string, props: Record<string, string | number | boolean>) => void) | null): BrainAnalytics {
  return (event, props) => {
    try {
      sink()?.(event, { ...props });
    } catch (error: unknown) {
      console.warn("[brain] analytics capture failed:", error instanceof Error ? error.name : typeof error);
    }
  };
}
