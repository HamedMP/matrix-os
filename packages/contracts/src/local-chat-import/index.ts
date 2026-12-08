export const LOCAL_CHAT_IMPORT_BATCH_LIMIT = 32;
/** Defensive catalog capacity; independent of the owner's selected import count. */
export const LOCAL_CHAT_DISCOVERY_LIMIT = 20_000;
export { readLocalChatJsonl } from "#local-chat-import/jsonl";
export type { LocalChatSourceEntry, LocalChatSourceRecord, LocalChatSourceIssue } from "#local-chat-import/jsonl";
export { reconstructLocalChat } from "#local-chat-import/reconstruct";
export { isInjectedContext } from "#local-chat-import/blocks";
export { isLocalChatTitleMetadata } from "#local-chat-import/title";
export type { ImportHarness, LocalTranscriptHarness, ImportProjection, ImportSource, ImportBlock, ImportConversation } from "#local-chat-import/types";

export { uploadLocalChatArchive, LocalChatTransferError } from "#local-chat-import/client";
export type { LocalChatImportPayload, LocalChatImportRequest, LocalChatUploadSource, LocalChatImportProgress } from "#local-chat-import/client";

export { previewLocalChatSource, LocalChatPreviewError } from "#local-chat-import/preview";
export type { LocalChatSourcePreview, LocalChatImportCounts } from "#local-chat-import/preview";

export { createLocalChatHttpTransport } from "#local-chat-import/http";

export { localChatImportErrorText, LocalChatImportDisplayError } from "#local-chat-import/errors";
