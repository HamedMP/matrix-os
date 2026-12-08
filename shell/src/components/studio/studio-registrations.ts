/**
 * Web Desktop / Web Canvas Studio registration host (spec 2781 R12, program D12). Imported once from
 * app/providers.tsx before the first render. Each workstream adds ONE import line below for its own
 * registration module; the module calls `registerRailItem`, `registerTabSurface`, … itself.
 */
import { registerStudioBuiltins } from "@matrix-os/ui/studio";

registerStudioBuiltins();

// ── Workstream registrations (one line each, alphabetical by workstream) ──
import "@/components/organization/team-studio"; // WS-11 Team
