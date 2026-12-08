export { deriveRabbitAttention, rabbitAriaLabel, IDLE_RABBIT_ATTENTION, type RabbitAttention, type RabbitAttentionState, type RabbitNeed } from "./rabbit-attention.js";
export { normalizeAgentContext, contextKey, MAX_AGENT_CONTEXT_CHIPS, type AgentContextRef } from "./context.js";
export {
  createMatrixAgentStore, matrixAgentStore, matrixAgent, openMatrixAgent, MatrixAgentStoreProvider, useMatrixAgent, useMatrixAgentStore, MAX_AGENT_DRAFT_CHARS,
  type MatrixAgentSnapshot, type MatrixAgentState, type MatrixAgentStore, type MatrixAgentSurface, type OpenMatrixAgentOptions,
} from "./matrix-agent-store.js";
export { RabbitGlyph } from "./RabbitGlyph.js";
export { RabbitMark } from "./RabbitMark.js";
export { RabbitBadge } from "./RabbitBadge.js";
export { useStudioV2VoiceEnabled, useVoiceFlag, createVoiceFlagStore, useVoiceFlagStore, type VoiceFlagStore, parseMatrixFlags, resolveVoiceFlag, STUDIO_V2_FLAG, STUDIO_V2_VOICE_FLAG, STUDIO_V2_VOICE_LOCAL_STT_FLAG, MATRIX_FLAGS_STORAGE_KEY, type VoiceFlag, type VoiceFlagValues } from "./flags.js";
export { useMatrixAgentInboxFeed, MATRIX_AGENT_FEED_INTERVAL_MS } from "./use-matrix-agent-inbox-feed.js";
export {
  DEFAULT_RABBIT_PLACEMENT, RABBIT_SIZE, SNAP_ZONE, SNAP_COYOTE, releasePlacement, resolveRabbitPoint, snapEdgeAt, nudgePlacement, placePeek, parseRabbitPlacement,
  type MatrixAgentView, type RabbitEdge, type RabbitPlacement,
} from "./placement.js";
export { useRabbitPlacement, loadRabbitPlacement, saveRabbitPlacement, rabbitPlacementKey, browserRabbitPlacementStorage, type RabbitPlacementStorage } from "./placement-store.js";
export { MinimizedRabbit } from "./MinimizedRabbit.js";
export { AttentionPeek } from "./AttentionPeek.js";
export { PEEK_VISIBLE_MS, COMPOSER_SELECTOR, peekText } from "./peek.js";
export type { AgentInboxTarget } from "../agent-inbox-model.js";
export { MatrixAgentOverlay, MatrixAgentPanel, MatrixAgentBody, type MatrixAgentBodyProps } from "./MatrixAgentOverlay.js";
export { useMatrixAgentShortcut } from "./use-matrix-agent-shortcut.js";
export { MAX_OVERLAY_TRANSCRIPT, type MatrixAgentChatPort, type MatrixAgentTranscriptItem } from "./chat-port.js";
export { formatContextPreamble, pageContext } from "./context.js";
export { overlayTalkAction } from "./overlay-talk.js";
export { MATRIX_AGENT_QUICK_STARTS } from "./quick-starts.js";
export { matrixAgentStudioCommands, STUDIO_VOICE_FLAG } from "./studio-commands.js";
export { MobileRabbitFab, HOLD_TO_TALK_MS } from "./MobileRabbitFab.js";
export { AgentSheet } from "./AgentSheet.js";
