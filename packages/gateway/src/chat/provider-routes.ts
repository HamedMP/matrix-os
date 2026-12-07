import { CanonicalChatSafeErrorSchema } from "@matrix-os/contracts";
import { Hono, type Context } from "hono";
import { z } from "zod/v4";
import type { RequestPrincipal } from "../request-principal.js";
import {
  ProviderCatalogUnavailableError,
  type ChatProviderCatalogService,
} from "./provider-catalog.js";

export function createChatProviderRoutes(options: {
  catalog: Pick<ChatProviderCatalogService, "getCatalog" | "refresh">;
  getPrincipal: (context: Context) => RequestPrincipal;
}): Hono {
  const routes = new Hono();
  routes.get("/api/chat-providers", async (context) => {
    const principal = options.getPrincipal(context);
    try {
      if ((context.req.queries("includeSettingsSetupActions")?.length ?? 0) > 1
        || (context.req.queries("includeObservationState")?.length ?? 0) > 1) {
        return context.json({ error: "Invalid request" }, 400);
      }
      const query = z.object({
        refresh: z.enum(["true", "false"]).optional(),
        includeConnectionLabels: z.enum(["true", "false"]).optional(),
        includeConnectionState: z.enum(["true", "false"]).optional(),
        includeFundingState: z.enum(["true", "false"]).optional(),
        includeChatFunding: z.enum(["true", "false"]).optional(),
        includeSettingsSetupActions: z.enum(["true", "false"]).optional(),
        includeObservationState: z.enum(["true", "false"]).optional(),
        includeAntigravity: z.enum(["true", "false"]).optional(),
      }).strict().safeParse({
        refresh: context.req.query("refresh"),
        includeConnectionLabels: context.req.query("includeConnectionLabels"),
        includeConnectionState: context.req.query("includeConnectionState"),
        includeFundingState: context.req.query("includeFundingState"),
        includeChatFunding: context.req.query("includeChatFunding"),
        includeSettingsSetupActions: context.req.query("includeSettingsSetupActions"),
        includeObservationState: context.req.query("includeObservationState"),
        includeAntigravity: context.req.query("includeAntigravity"),
      });
      if (!query.success) return context.json({ error: "Invalid request" }, 400);
      const readOptions = query.data.includeSettingsSetupActions === "true"
        ? { includeSettingsSetupActions: true } : undefined;
      const catalog = query.data.refresh === "true"
        ? await options.catalog.refresh(principal, ...(readOptions ? [readOptions] : []))
        : readOptions
          ? await options.catalog.getCatalog(principal, undefined, readOptions)
          : await options.catalog.getCatalog(principal);
      // Older clients validate instances strictly. Presentation additions must be
      // negotiated on the wire, without modifying the authoritative admission catalog.
      // Older clients also reject the antigravity driver kind, so it is opt-in.
      const antigravity = query.data.includeAntigravity === "true";
      return context.json({
        ...catalog,
        ...(antigravity || !catalog.drivers ? {} : { drivers: catalog.drivers.filter(driver => driver.kind !== "antigravity") }),
        instances: catalog.instances.filter(instance => antigravity || instance.driverKind !== "antigravity").map(({ connectionLabel, connectionState, observationState, ...legacy }) => ({
          ...legacy,
          ...(query.data.includeObservationState === "true" && observationState ? { observationState } : {}),
          ...(query.data.includeConnectionLabels === "true" && connectionLabel !== undefined ? { connectionLabel } : {}),
          ...(query.data.includeConnectionState === "true" && connectionState !== undefined ? {
            connectionState: connectionState === "budget_exceeded" && query.data.includeChatFunding !== "true"
              ? "unavailable" : connectionState === "credit_reserved" && query.data.includeFundingState !== "true"
                ? "credit_required" : connectionState,
          } : {}),
        })),
      });
    } catch (error: unknown) {
      const retryable = error instanceof ProviderCatalogUnavailableError && error.retryable;
      console.warn(
        "[chat-providers] Provider catalog request failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
      return context.json({
        error: CanonicalChatSafeErrorSchema.parse({
          code: "service_unavailable",
          safeMessage: "Provider catalog is temporarily unavailable.",
          retryable,
          ...(retryable ? { recoveryActions: ["retry"] } : {}),
        }),
      }, 503);
    }
  });
  return routes;
}
