import type { StudioV2Port } from "../server/studio-v2-startup.js";
import type { BrainCapturePort } from "./capture-service.js";
import type { BrainSearchPort } from "./search-port.js";

export const BRAIN_CAPTURE_PORT: StudioV2Port<BrainCapturePort> = { id: "brain.capture" };
export const BRAIN_SEARCH_PORT: StudioV2Port<BrainSearchPort> = { id: "brain.search" };
export const FEATURE_GATE_PORT: StudioV2Port<{ isEnabled(flag: string): Promise<boolean> }> = { id: "public-api.featureGate" };
