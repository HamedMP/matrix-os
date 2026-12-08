import { defineStudioV2Port } from "../server/studio-v2-startup.js";
import type { BrainCapturePort } from "./capture-service.js";
import type { BrainFileMovesPort } from "./file-moves.js";
import type { BrainSearchPort } from "./search-port.js";
import type { BrainDailyResponse, BrainEntity, BrainEntityKind, BrainEntityStatus } from "@matrix-os/contracts/brain";
import type { BrainAppPlacer } from "./onboarding/suggestions.js";

/**
 * Brain's module-to-module services (program D20). Consumers read them lazily, at request time:
 * - `brain.capture`: Telegram/WhatsApp (WS-13), the share sheet (WS-17) and Chat write into Brain;
 * - `brain.search`: Chat (WS-5) and the kernel `memory_search` delegation read from it.
 */
export const BRAIN_CAPTURE_PORT = defineStudioV2Port<BrainCapturePort>("brain.capture");
export const BRAIN_SEARCH_PORT = defineStudioV2Port<BrainSearchPort>("brain.search");
export const BRAIN_FILE_MOVES_PORT = defineStudioV2Port<BrainFileMovesPort>("brain.fileMoves");

/**
 * Read-only views for WS-6 routines (program interfaces: `brain.daily.get`, `brain.entities.list`).
 * Reads take no Brain lock, so a routine waiting on Brain can never deadlock with Brain (spec §9).
 */
export interface BrainDailyPort {
  get(ownerId: string, localDate: string): Promise<BrainDailyResponse>;
}
export interface BrainEntitiesPort {
  list(ownerId: string, filter?: { kind?: BrainEntityKind; status?: BrainEntityStatus }): Promise<BrainEntity[]>;
}
export const BRAIN_DAILY_PORT = defineStudioV2Port<BrainDailyPort>("brain.daily");
export const BRAIN_ENTITIES_PORT = defineStudioV2Port<BrainEntitiesPort>("brain.entities");

/** Consumed: WS-9's new-app placer (same id and shape as WS-9's token). Null: accepted apps stay in the launcher. */
export const DESKTOP_PLACE_NEW_PORT = defineStudioV2Port<BrainAppPlacer>("desktop.icons.placeNew");

/** Consumed (D25): WS-2's featureGate, so PostHog and platform flags reach Brain. Read per request. */
export const FEATURE_GATE_PORT = defineStudioV2Port<{ isEnabled(flag: string): Promise<boolean> }>("public-api.featureGate");

/** Consumed (O-2): WS-15's onboarding free allowance, reserved before each model turn. Absent → local rules. */
export const FREE_ONBOARDING_ALLOWANCE = "lifecycle.freeOnboardingAllowance";

export interface FreeOnboardingAllowance {
  reserve(ownerId: string, turnId: string): Promise<"ok" | "exhausted">;
  release(ownerId: string, turnId: string): Promise<void>;
}

export interface BrainPorts {
  [FREE_ONBOARDING_ALLOWANCE]?: FreeOnboardingAllowance;
}

export const FREE_ONBOARDING_ALLOWANCE_PORT = defineStudioV2Port<FreeOnboardingAllowance>(FREE_ONBOARDING_ALLOWANCE);
