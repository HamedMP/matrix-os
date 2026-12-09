import type { StoreInstallSource } from "@matrix-os/contracts/store";

/** The parts of a Store route that say where the owner found an app (StoreView's Route fits it). */
export type StoreSourceRoute =
  | { kind: "discover" | "search" | "category" | "my-apps" | "publishing" | "org"; [field: string]: unknown }
  | { kind: "section"; section: string; [field: string]: unknown }
  | { kind: "listing"; id: string; from: StoreSourceRoute; [field: string]: unknown };

/**
 * Where an install started (R-PS-3, Codex r8 P1-6): the page Get was pressed on, a listing opened
 * from a shared link (`linkListingId`, the listing the Store was launched at), or `other`. Coarse by
 * design: never a query, a category or a page.
 */
export function storeInstallSource(route: StoreSourceRoute, linkListingId?: string): StoreInstallSource {
  switch (route.kind) {
    case "search": return "search";
    case "category": return "category";
    case "org": return "org";
    case "section": return route.section === "forYou" ? "made_for_you" : "other";
    case "listing": return linkListingId !== undefined && route.id === linkListingId && route.from.kind === "discover" ? "link" : storeInstallSource(route.from, linkListingId);
    default: return "other";
  }
}
