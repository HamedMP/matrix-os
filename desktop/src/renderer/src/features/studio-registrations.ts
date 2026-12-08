/**
 * Electron Desktop's Studio registration host (spec 2781 R12, program D12). Imported once from App.tsx
 * before the first render. Each workstream adds ONE import line below for its own registration module;
 * the module calls `registerRailItem`, `registerTabSurface`, … from `@matrix-os/ui/studio` itself.
 */
import { registerStudioBuiltins } from "@matrix-os/ui/studio";

registerStudioBuiltins();

// ── Workstream registrations (one line each, alphabetical by workstream) ──
import "@matrix-os/ui/growth/studio"; // ws16 growth
