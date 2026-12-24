export { spawnKernel } from "./kernel.js";
export { readClaudeModelInventory } from "./claude-model-inventory.js";
export type { KernelEvent, KernelResult } from "./kernel.js";
export { parseFrontmatter } from "./agents.js";
export {
  DEFAULT_KERNEL_EFFORT,
  DEFAULT_KERNEL_MODEL,
  kernelOptions,
  loadKernelConfigFile,
  loadKernelConfigFileAsync,
  resolveKernelConfigFile,
  resolveKernelConfigFileAsync,
} from "./options.js";
export type { KernelConfig, KernelEffort } from "./options.js";
export type { OsViewAgentTools } from "./ipc-server.js";
export type { TerminalAgentKernelTools } from "./tools/terminal-agents.js";
export type { ProjectTaskKernelBinding } from "./tools/project-tasks.js";
export type { OwnerAudioTranscriber } from "./tools/transcribe-audio.js";
export { createDB } from "./db.js";
export type { MatrixDB } from "./db.js";
export { ensureHome, generateTemplateManifest, smartSyncTemplate } from "./boot.js";
export type { SyncReport } from "./boot.js";
export { buildSystemPrompt, estimateTokens } from "./prompt.js";
export { loadSoul, loadIdentity, loadUser, loadBootstrap } from "./soul.js";
export {
  loadSkills,
  loadSkillBody,
  buildSkillsToc,
  loadComposableSkills,
  clearSkillCache,
  cacheKnowledgeFiles,
  getKnowledge,
  clearKnowledgeCache,
} from "./skills.js";
export type { SkillDefinition } from "./skills.js";
export { skillSources } from "./skill-sources.js";
export type { SkillSource } from "./skill-sources.js";
export {
  loadHealthCheckTargets,
  checkModuleHealth,
  backupModule,
  restoreModule,
  createHeartbeat,
} from "./heartbeat.js";
export type {
  HealthTarget,
  HealthCheckResult,
  ModuleHealth,
  HeartbeatConfig,
  Heartbeat,
} from "./heartbeat.js";
export { createTask, claimTask, completeTask, failTask, listTasks, getTask } from "./ipc.js";
export { createGitSnapshotHook, createApprovalHook, createFileAuditHook } from "./hooks.js";
export type { RequestApprovalFn } from "./hooks.js";
export { shouldRequireApproval, DEFAULT_APPROVAL_POLICY } from "./approval.js";
export type { ApprovalPolicy, ToolPattern } from "./approval.js";
export {
  createProtectedFilesHook,
  createWatchdog,
  PROTECTED_FILE_PATTERNS,
} from "./evolution.js";
export type { WatchdogConfig, Watchdog } from "./evolution.js";
export {
  parseSetupPlan,
  writeSetupPlan,
  getPersonaSuggestions,
} from "./onboarding.js";
export type {
  SetupPlan,
  AppSuggestion,
  SkillSuggestion,
  PersonalityConfig,
  PersonaSuggestions,
} from "./onboarding.js";
export { buildSafeModePrompt, safeModeAgentDef } from "./safe-mode.js";
export { loadHandle, saveIdentity, deriveAiHandle } from "./identity.js";
export type { Identity } from "./identity.js";
export { createMemoryStore, extractMemories } from "./memory.js";
export type { MemoryStore, MemoryEntry, MemoryCandidate } from "./memory.js";
export { createImageClient, DEFAULT_ICON_STYLE, loadIconStyle, buildIconPrompt, generateIconBatch } from "./image-gen.js";
export type { ImageClient, ImageResult, IconBatchResult } from "./image-gen.js";
export { createUsageTracker } from "./usage.js";
export type { UsageTracker, UsageEntry, UsageSummary } from "./usage.js";
export { loadAppMeta } from "./app-meta.js";
export type { AppMeta } from "./app-meta.js";
export { createAuditLogger, rotateActivityLog, cleanOldLogs } from "./audit.js";
export type { AuditLogger, AuditEntry, AuditLogEntry } from "./audit.js";
export { detectAppType, createReactScaffold, registerModule, scaffoldOwnerBlock } from "./build-pipeline.js";
export type { ModuleEntry, OwnerBlockScaffold } from "./build-pipeline.js";
export { generateAppText } from "./app-ai.js";
export { runComposeKernelTurn } from "./compose-turn.js";
export type { ComposeKernelTurnOptions, ComposeKernelTurnResult } from "./compose-turn.js";
export {
  BLACKBOARD_IPC_TOOL_NAMES,
  BLACKBOARD_TOOL_NAMES,
  BlackboardToolDepsError,
  blackboardToolContext,
  blackboardToolDefinitions,
} from "./tools/blackboard.js";
export type {
  BlackboardAskResult,
  BlackboardBlockInput,
  BlackboardToolDefinition,
  BlackboardToolDeps,
  BlackboardToolResult,
} from "./tools/blackboard.js";
export { blackboardSkillPath, COMPOSE_SYSTEM_PROMPT, composeSystemPrompt, composeUserMessage, fenceBlackboardView, fenceSourceSamples, loadBlackboardSkill } from "./tools/blackboard-prompt.js";
export type { ComposeMessageInput } from "./tools/blackboard-prompt.js";
