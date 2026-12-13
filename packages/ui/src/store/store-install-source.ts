import type { StoreInstallSource } from "@matrix-os/contracts/store";

/** The parts of a Store route that say where the owner found an app (StoreView's Route fits it). */
export type StoreSourceRoute =
  | { kind: "discover" | "search" | "category" | "my-apps" | "publishing" | "org"; [field: string]: unknown }
  | { kind: "section"; section: string; [field: string]: unknown }
  | { kind: "listing"; id: string; from: StoreSourceRoute; source?: StoreInstallSource; [field: string]: unknown };

/**
 * Where an install started (R-PS-3, Codex r8/r9 P1-6): the page Get was pressed on, or for a listing
 * the source its opener gave it (a shared link, a Made for you tile), else the page it was opened
 * from; `other` otherwise. Coarse by design: never a query, a category or a page.
 */
export function storeInstallSource(route: StoreSourceRoute): StoreInstallSource {
  switch (route.kind) {
    case "search": return "search";
    case "category": return "category";
    case "org": return "org";
    case "section": return route.section === "forYou" ? "made_for_you" : "other";
    case "listing": return route.source ?? storeInstallSource(route.from);
    default: return "other";
  }
}
