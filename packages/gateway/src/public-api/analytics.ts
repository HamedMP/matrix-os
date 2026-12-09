/**
 * Gateway product events for the public API, views and themes (spec 2773,
 * PostHog events). Properties are enums, counts and booleans only: never
 * token names, ids, URLs or paths. The composer's PRODUCT_ANALYTICS_PORT is
 * bound in the ws2-public-api module and read at capture time.
 */
export type PublicApiEvent =
  | { event: "public_api_call"; properties: { operation: string; result: string; transport: "rest" | "mcp" | "cli"; caller: "owner" | "token" } }
  | { event: "public_api_denied"; properties: { operation: string; transport: "rest" | "mcp" | "cli"; caller: "owner" | "token" } }
  | { event: "theme_applied"; properties: { source: "builtin" | "file" | "app" } }
  | { event: "theme_rejected"; properties: { source: "builtin" | "file" | "app" } };

type Capture = (event: string, properties: Record<string, string | number | boolean>) => void;

export const PUBLIC_API_CALL_SAMPLE_RATE = 0.01;
let sink: (() => Capture | null) | null = null;
let random: () => number = Math.random;

export function bindPublicApiAnalytics(resolve: (() => Capture | null) | null, options: { random?: () => number } = {}): void {
  sink = resolve;
  random = options.random ?? Math.random;
}

export function capturePublicApiEvent(input: PublicApiEvent): void {
  if (input.event === "public_api_call" && random() >= PUBLIC_API_CALL_SAMPLE_RATE) return;
  try {
    sink?.()?.(input.event, input.properties);
  } catch (error: unknown) {
    // Analytics never fails a call.
    console.warn("[public-api] analytics capture failed", error instanceof Error ? error.name : "UnknownError");
  }
}

/** The client that sent a call, from `x-matrix-transport` (the CLI and `matrix mcp` set it); anything else is REST. */
export function transportOf(header: string | undefined): "rest" | "mcp" | "cli" {
  return header === "mcp" || header === "cli" ? header : "rest";
}
