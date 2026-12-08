import { defineStudioV2Port } from "../server/studio-v2-startup.js";
import type { BrainCapturePort } from "./capture-service.js";
import type { BrainSearchPort } from "./search-port.js";

/**
 * Brain's module-to-module services (program D20). Consumers read them lazily, at request time:
 * - `brain.capture`: Telegram/WhatsApp (WS-13), the share sheet (WS-17) and Chat write into Brain;
 * - `brain.search`: Chat (WS-5) and the kernel `memory_search` delegation read from it.
 */
export const BRAIN_CAPTURE_PORT = defineStudioV2Port<BrainCapturePort>("brain.capture");
export const BRAIN_SEARCH_PORT = defineStudioV2Port<BrainSearchPort>("brain.search");
