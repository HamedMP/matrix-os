export { deriveRabbitAttention, rabbitAriaLabel, IDLE_RABBIT_ATTENTION, type RabbitAttention, type RabbitAttentionState, type RabbitNeed } from "./rabbit-attention.js";
export { normalizeAgentContext, contextKey, MAX_AGENT_CONTEXT_CHIPS, type AgentContextRef } from "./context.js";
export {
  createMatrixAgentStore, matrixAgentStore, matrixAgent, openMatrixAgent, MatrixAgentStoreProvider, useMatrixAgent, useMatrixAgentStore, MAX_AGENT_DRAFT_CHARS,
  type MatrixAgentSnapshot, type MatrixAgentState, type MatrixAgentStore, type MatrixAgentSurface, type OpenMatrixAgentOptions,
} from "./matrix-agent-store.js";
export { RabbitGlyph } from "./RabbitGlyph.js";
export { RabbitMark } from "./RabbitMark.js";
export { RabbitBadge } from "./RabbitBadge.js";
export { useStudioV2VoiceEnabled, parseMatrixFlags, flagsAllow, STUDIO_V2_FLAG, STUDIO_V2_VOICE_FLAG, MATRIX_FLAGS_STORAGE_KEY } from "./flags.js";
export { useMatrixAgentInboxFeed, MATRIX_AGENT_FEED_INTERVAL_MS } from "./use-matrix-agent-inbox-feed.js";
