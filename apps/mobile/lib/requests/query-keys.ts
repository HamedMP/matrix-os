import type { FilePlace } from "@/lib/computer-files";

export const mobileQueryKeys = {
  activeComputer: (userId: string) => ["mobile", "computers", "active", userId] as const,
  computers: (userId: string) => ["mobile", "computers", "list", userId] as const,
  canonicalChats: (userId: string, computerKey: string) => [
    "mobile",
    "chats",
    userId,
    computerKey,
  ] as const,
  // The three keys below extend `canonicalChats`, so refreshing the chat list
  // (a sent message, a chat event) marks them stale along with it.
  canonicalChatsOlder: (userId: string, computerKey: string) => [
    "mobile",
    "chats",
    userId,
    computerKey,
    "older",
  ] as const,
  projectChats: (userId: string, computerKey: string, projectId: string) => [
    "mobile",
    "chats",
    userId,
    computerKey,
    "project",
    projectId,
  ] as const,
  /** `query` is the search text, or empty for every archived chat. */
  archivedChats: (userId: string, computerKey: string, query: string) => [
    "mobile",
    "chats",
    userId,
    computerKey,
    "archived",
    query,
  ] as const,
  canonicalChatDetail: (userId: string, computerKey: string, chatId: string) => [
    "mobile",
    "chats",
    "detail",
    userId,
    computerKey,
    chatId,
  ] as const,
  /** The start every `chatSearch` key shares, for changing a chat in all of them. */
  chatSearches: (userId: string, computerKey: string) => ["mobile", "chats", "search", userId, computerKey] as const,
  /** `scope` is a project id, "global" for chats in no project, or "all". */
  chatSearch: (userId: string, computerKey: string, scope: string, query: string) => [
    "mobile",
    "chats",
    "search",
    userId,
    computerKey,
    scope,
    query,
  ] as const,
  botChat: (userId: string, gatewayUrl: string, chatId: string) => [
    "native-bot-chat", userId, gatewayUrl, chatId,
  ] as const,
  chatProviderCatalog: (userId: string, computerKey: string) => [
    "mobile",
    "chat-providers",
    userId,
    computerKey,
  ] as const,
  projects: (userId: string, computerKey: string) => [
    "mobile",
    "projects",
    userId,
    computerKey,
  ] as const,
  matrixCredit: (userId: string, computerKey: string) => [
    "mobile",
    "credit",
    userId,
    computerKey,
  ] as const,
  agents: (userId: string, computerKey: string) => [
    "mobile",
    "agents",
    userId,
    computerKey,
  ] as const,
  /** The start every `agentStatuses` key shares, for refreshing them whichever agents they cover. */
  agentStatusesAll: (userId: string, computerKey: string) => [
    "mobile",
    "agents",
    "status",
    userId,
    computerKey,
  ] as const,
  /** `agentIds` names the agents the statuses were read for, so a changed list reads again. */
  agentStatuses: (userId: string, computerKey: string, agentIds: string) => [
    "mobile",
    "agents",
    "status",
    userId,
    computerKey,
    agentIds,
  ] as const,
  fileLists: (userId: string, computerKey: string) => ["mobile", "files", userId, computerKey] as const,
  files: (userId: string, computerKey: string, path: string) => [
    ...mobileQueryKeys.fileLists(userId, computerKey),
    path,
  ] as const,
  fileSearches: (userId: string, computerKey: string) => ["mobile", "files", "search", userId, computerKey] as const,
  fileSearch: (userId: string, computerKey: string, query: string, limit: number) => [
    ...mobileQueryKeys.fileSearches(userId, computerKey),
    query,
    limit,
  ] as const,
  filePreviews: (userId: string, computerKey: string) => ["mobile", "files", "preview", userId, computerKey] as const,
  /** `place` is null until the file's project is known. */
  filePreview: (userId: string, computerKey: string, place: FilePlace | null) => [
    ...mobileQueryKeys.filePreviews(userId, computerKey),
    place,
  ] as const,
  computerPhoto: (userId: string, computerKey: string, path: string) => [
    "mobile",
    "files",
    "photo",
    userId,
    computerKey,
    path,
  ] as const,
  terminals: (userId: string, computerKey: string) => [
    "mobile",
    "terminals",
    userId,
    computerKey,
  ] as const,
  integrations: (userId: string, computerKey: string) => [
    "mobile",
    "integrations",
    userId,
    computerKey,
  ] as const,
  apps: (userId: string, computerKey: string) => [
    "mobile",
    "apps",
    userId,
    computerKey,
  ] as const,
  appSession: (userId: string, computerKey: string, slug: string) => [
    "mobile",
    "apps",
    "session",
    userId,
    computerKey,
    slug,
  ] as const,
  /** What the computer's speech offers; read once per computer, not per chat. */
  speechCapabilities: (userId: string, computerKey: string) => [
    "mobile",
    "speech",
    "capabilities",
    userId,
    computerKey,
  ] as const,
  systemInfo: (userId: string, computerKey: string) => [
    "mobile",
    "settings",
    "system",
    userId,
    computerKey,
  ] as const,
  billing: (userId: string, runtimeSlot: string) => [
    "mobile",
    "settings",
    "billing",
    userId,
    runtimeSlot,
  ] as const,
  /** Billing status v3 and StoreKit's prices, for App Store billing on iOS (spec 2796). */
  appStoreBilling: (userId: string) => [
    "mobile",
    "settings",
    "app-store-billing",
    userId,
  ] as const,
  /** When the owner last changed, or may have changed, the plan with Apple. */
  appStoreChangedAt: (userId: string) => [
    "mobile",
    "settings",
    "app-store-changed-at",
    userId,
  ] as const,
  appStoreProducts: (userId: string) => [
    "mobile",
    "settings",
    "app-store-products",
    userId,
  ] as const,
  accountDeletion: (userId: string) => [
    "mobile",
    "settings",
    "account-deletion",
    userId,
  ] as const,
};
