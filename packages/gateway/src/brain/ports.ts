import type { StudioV2Port } from "../server/studio-v2-startup.js";
import type { BrainCapturePort } from "./capture-service.js";
import type { BrainFileMovesPort } from "./file-moves.js";
import type { BrainSearchPort } from "./search-port.js";

export const BRAIN_CAPTURE_PORT: StudioV2Port<BrainCapturePort> = { id: "brain.capture" };
export const BRAIN_FILE_MOVES_PORT: StudioV2Port<BrainFileMovesPort> = { id: "brain.fileMoves" };
export const BRAIN_SEARCH_PORT: StudioV2Port<BrainSearchPort> = { id: "brain.search" };
export const FEATURE_GATE_PORT: StudioV2Port<{ isEnabled(flag: string): Promise<boolean> }> = { id: "public-api.featureGate" };

export const FREE_ONBOARDING_ALLOWANCE = "lifecycle.freeOnboardingAllowance";

export interface FreeOnboardingAllowance {
  reserve(ownerId: string, turnId: string): Promise<"ok" | "exhausted">;
  release(ownerId: string, turnId: string): Promise<void>;
}

export interface BrainPorts {
  [FREE_ONBOARDING_ALLOWANCE]?: FreeOnboardingAllowance;
}

export const FREE_ONBOARDING_ALLOWANCE_PORT: StudioV2Port<FreeOnboardingAllowance> = { id: FREE_ONBOARDING_ALLOWANCE };
