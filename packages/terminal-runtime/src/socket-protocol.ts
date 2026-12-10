import {
  ProjectIdSchema,
  SafeDisplayStringSchema,
  TerminalEndedTabRestartSchema,
  TerminalPaneActionSchema,
  TerminalNativeHostRefSchema,
  TerminalRefSchema,
  TerminalTabIdSchema,
  TerminalWorkspaceIdSchema,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { TERMINAL_RUNTIME_PROTOCOL_ERROR_CODES } from "./errors.js";
import { TerminalCommandStateRefSchema } from "./terminal-command-state.js";
import { TerminalCommandResultRefSchema } from './terminal-command-state.js';
import { TerminalEndedTabArchiveRequestSchema } from "./terminal-ended-tab-archive.js";
import { TerminalScreenCaptureRequestSchema } from "./screen-capture.js";
import { TerminalSearchRequestSchema } from "./terminal-search.js";

const RequestIdSchema = z.string().regex(/^req_[0-9a-f]{32}$/);
const RequestBase = { version: z.literal(1), requestId: RequestIdSchema };

const NativeTabAdmissionSchema = z.object({
  workspaceId: TerminalWorkspaceIdSchema, tabId: TerminalTabIdSchema,
  name: SafeDisplayStringSchema, cwd: z.string().max(4096), nativeHost: TerminalNativeHostRefSchema,
  agent: z.object({ providerId: z.string().min(1).max(80).regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/),
    threadId: z.string().regex(/^thread_[A-Za-z0-9_-]+$/).optional() }).strict().optional(),
}).strict();
const NativeTabCompletionSchema = TerminalRefSchema.extend({
  expectedIncarnation: z.string().regex(/^ti_[a-f0-9]{32}$/), nativeHost: TerminalNativeHostRefSchema, attach: z.boolean(),
  settlementToken: z.string().regex(/^[a-f0-9]{64}$/), outcome: z.enum(["never-dispatched", "settled", "uncertain"]),
}).strict();

export const TerminalRuntimeRequestSchema = z.discriminatedUnion("operation", [
  z.object({ ...RequestBase, operation: z.literal("PrepareNativeTab"), input: NativeTabAdmissionSchema }).strict(),
  z.object({ ...RequestBase, operation: z.literal("CompleteNativeTab"), input: NativeTabCompletionSchema }).strict(),
  // Adopted Herdr spaces (scope `herdr`, spec 2772 herdr-import) only when asked: an older
  // gateway's strict workspace parser never receives them.
  z.object({ ...RequestBase, operation: z.literal("ListWorkspaces"), input: z.object({ includeHerdr: z.literal(true).optional() }).strict() }).strict(),
  z.object({ ...RequestBase, operation: z.literal("ListAgentStatuses"), input: z.object({}).strict() }).strict(),
  z.object({ ...RequestBase, operation: z.literal("ListAgentFacts"), input: z.object({ includeCwd: z.literal(true).optional() }).strict() }).strict(),
  z.object({ ...RequestBase, operation: z.literal("ListHerdrImport"), input: z.object({}).strict() }).strict(),
  // Herdr import phase 3c (spec 2772): adopt a Herdr space minus a checklist; un-adopt never kills.
  z.object({ ...RequestBase, operation: z.literal("AdoptHerdrTerminals"), input: z.object({
    session: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
    spaceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    exclude: z.array(z.string().regex(/^t[0-9a-z]{1,10}$/)).max(256),
  }).strict() }).strict(),
  z.object({ ...RequestBase, operation: z.literal("UnadoptHerdrTerminals"), input: z.object({
    workspaceId: TerminalWorkspaceIdSchema,
    tabIds: z.array(TerminalTabIdSchema).max(256).optional(),
  }).strict() }).strict(),
  z.object({ ...RequestBase, operation: z.literal("EngineMigration"), input: z.object({
    action: z.enum(["request", "migrate", "rollback"]),
  }).strict() }).strict(),
  z.object({ ...RequestBase, operation: z.literal("EngineStatus"), input: z.object({}).strict() }).strict(),
  z.object({ ...RequestBase, operation: z.literal("Directory"), input: z.object({}).strict() }).strict(),
  z.object({ ...RequestBase, operation: z.literal("Search"), input: TerminalSearchRequestSchema }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("ResolvePane"),
    input: z.object({
      sessionName: z.string().regex(/^matrix-(?:w-|rt_)[0-9a-f]{32}$/),
      paneId: z.string().regex(/^[0-9]{1,9}$/),
    }).strict(),
  }).strict(),
  z.object({ ...RequestBase, operation: z.literal("GetCommandState"), input: TerminalCommandStateRefSchema }).strict(),
  z.object({ ...RequestBase, operation: z.literal("CaptureScreen"), input: TerminalScreenCaptureRequestSchema }).strict(),
  z.object({ ...RequestBase, operation: z.literal('GetCommandResult'), input: TerminalCommandResultRefSchema }).strict(),
  z.object({ ...RequestBase, operation: z.literal("ArchiveEndedTab"), input: TerminalEndedTabArchiveRequestSchema }).strict(),
  z.object({ ...RequestBase, operation: z.literal("RestartEndedTab"), input: TerminalRefSchema.extend(TerminalEndedTabRestartSchema.shape).strict() }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("EnsureWorkspace"),
    input: z.object({ projectId: ProjectIdSchema.optional() }).strict(),
  }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("CreateTab"),
    input: z.object({
      workspaceId: TerminalWorkspaceIdSchema,
      tabId: TerminalTabIdSchema.optional(),
      name: SafeDisplayStringSchema,
      cwd: z.string().max(4096),
      accessScope: z.enum(["owner", "chat"]).optional(),
      nativeHost: TerminalNativeHostRefSchema.optional(),
      command: z.array(z.string().min(1).max(4096)).min(1).max(128).optional(),
      agent: z.object({
        providerId: z.string().min(1).max(80).regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/),
        threadId: z.string().regex(/^thread_[A-Za-z0-9_-]+$/).optional(),
      }).strict().optional(),
    }).strict(),
  }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("GetSnapshot"),
    input: TerminalCommandStateRefSchema,
  }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("RenameTab"),
    input: TerminalRefSchema.extend({
      name: SafeDisplayStringSchema,
      baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }).strict(),
  }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("ReorderTabs"),
    input: z.object({
      workspaceId: TerminalWorkspaceIdSchema,
      tabIds: z.array(z.string().regex(/^tt_[0-9a-f]{32}$/)).max(10_000),
      baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }).strict(),
  }).strict(),
  z.object({ ...RequestBase, operation: z.literal("TerminateTab"), input: TerminalRefSchema.extend({
    expectedIncarnation: z.string().regex(/^ti_[a-f0-9]{32}$/).optional(),
  }).strict() }).strict(),
  z.object({ ...RequestBase, operation: z.literal("DeleteTab"), input: TerminalRefSchema }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("PaneAction"),
    input: TerminalRefSchema.extend({ action: TerminalPaneActionSchema }).strict(),
  }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("WriteInput"),
    input: TerminalRefSchema.extend({ data: z.string().min(1).max(64 * 1024),
      expectedIncarnation: z.string().regex(/^ti_[a-f0-9]{32}$/).optional() }).strict(),
  }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("UpdateTabUiState"),
    input: TerminalRefSchema.extend({
      placement: z.enum(["active", "background"]).optional(),
      lastSeenSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().optional(),
      pinned: z.boolean().optional(),
      baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }).strict(),
  }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("Resize"),
    input: TerminalRefSchema.extend({
      mode: z.enum(["hard", "soft"]),
      size: z.object({ cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) }).strict(),
    }).strict(),
  }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("DeletionImpact"),
    input: z.object({ workspaceId: TerminalWorkspaceIdSchema }).strict(),
  }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("DeleteWorkspace"),
    input: z.object({ workspaceId: TerminalWorkspaceIdSchema, confirmTerminate: z.boolean() }).strict(),
  }).strict(),
  z.object({
    ...RequestBase,
    operation: z.literal("Attach"),
    input: TerminalRefSchema.extend({
      viewerId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/),
      expectedIncarnation: z.string().regex(/^ti_[a-f0-9]{32}$/).optional(),
      fromSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
      mode: z.enum(["hard", "soft"]),
      size: z.object({ cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) }).strict(),
    }).strict(),
  }).strict(),
]);

export const TerminalRuntimeResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    version: z.literal(1),
    requestId: RequestIdSchema,
    ok: z.literal(true),
    result: z.unknown(),
  }).strict(),
  z.object({
    version: z.literal(1),
    requestId: RequestIdSchema.optional(),
    ok: z.literal(false),
    error: z.object({
      code: z.enum(TERMINAL_RUNTIME_PROTOCOL_ERROR_CODES),
      message: z.string().min(1).max(128),
    }).strict(),
  }).strict(),
]);

export type TerminalRuntimeRequest = z.infer<typeof TerminalRuntimeRequestSchema>;
export type TerminalRuntimeResponse = z.infer<typeof TerminalRuntimeResponseSchema>;
