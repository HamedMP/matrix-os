import { admittedOwnerHttpInput } from "./owner-http-input.js";
import { routineCreationContext } from "./routine-creation-policy.js";
import { chatContextRequestHash, type ChatAgentContext } from "./agent-context.js";
import { randomUUID } from "node:crypto";
import {
  CanonicalChatQueueAdmissionResponseSchema,
  CanonicalChatSafeErrorSchema,
  CanonicalQueueChatTurnRequestSchema,
  type CanonicalChatQueueAdmissionResponse,
  type CanonicalChatSafeError,
  type CanonicalQueueChatTurnRequest,
  canonicalExecutionRootProjectId,
} from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import { chatDefaultExecutionRoot, resolveChatTurnRoot } from "./execution-defaults.js";
import type { ChatExecutionRootResolver } from "./execution-root.js";
import {
  validateChatProviderSelection,
  type ChatProviderCatalogService,
} from "./provider-catalog.js";
import type { CanonicalChatProviderRegistry } from "./provider-adapter.js";
import type { ChatOwner } from "./records.js";
import type { ChatRepository } from "./repository.js";
import { unsupportedAgentPermissionMode } from "./agent-permission.js";
import type { GoogleModelHistoryReader } from "../google-data/runtime/model-history-reader.js";

export class CanonicalQueueAdmissionError extends Error {
  constructor(readonly safeError: CanonicalChatSafeError, readonly status: 400 | 404 | 409 | 503) {
    super(safeError.safeMessage);
    this.name = "CanonicalQueueAdmissionError";
  }
}

function safeError(
  code: CanonicalChatSafeError["code"],
  safeMessage: string,
  retryable = false,
  recoveryActions?: CanonicalChatSafeError["recoveryActions"],
): CanonicalChatSafeError {
  return CanonicalChatSafeErrorSchema.parse({
    code,
    safeMessage,
    retryable,
    ...(recoveryActions ? { recoveryActions } : {}),
  });
}

export function chatProviderRequirements(input: CanonicalQueueChatTurnRequest) {
  return {
    attachmentInputs: input.parts.filter(part => part.type === "attachment_reference"),
    attachments: input.parts.flatMap((part) =>
      part.type === "attachment_reference" ? [part.kind] : []
    ),
    resources: input.parts.flatMap((part) =>
      part.type === "resource_reference" ? [part.resource.kind] : []
    ),
    interactionMode: input.interactionMode,
    permissionMode: input.permissionMode,
    worktree: input.executionRoot?.kind === "worktree",
  };
}

export async function enqueueCanonicalQueuedTurn(options: {
  principal: RequestPrincipal;
  owner: ChatOwner;
  chatId: string;
  input: CanonicalQueueChatTurnRequest;
  repository: Pick<ChatRepository, "get" | "enqueueQueuedTurn" | "findQueuedAdmission">
    & Partial<Pick<ChatRepository, "getExecutionDefault">>;
  catalog: Pick<ChatProviderCatalogService, "getCatalog">;
  adapters: Pick<CanonicalChatProviderRegistry, "get">;
  executionRoots?: ChatExecutionRootResolver;
  agentContext?: ChatAgentContext;
  beforeRoutineCreationAdmission?: (input: import("./routine-creation-policy.js").RoutineCreationAdmission) => Promise<void>;
  provenance?: import("./turn-admission.js").CanonicalTurnProvenance;
  modelHistory?: GoogleModelHistoryReader;
  now: () => Date;
}): Promise<CanonicalChatQueueAdmissionResponse> {
  const input = CanonicalQueueChatTurnRequestSchema.parse(options.input);
  if (input.botCreation) throw new CanonicalQueueAdmissionError(safeError("capability_mismatch", "Send a new message with the current Bot draft after this run finishes."), 400);
  if (input.routineCreation && (options.owner.type !== "personal" || options.principal.userId !== options.owner.ownerId)) {
    throw new CanonicalQueueAdmissionError(safeError("authorization_failed", "Persistent task selection is unavailable."), 400);
  }
  const record = await options.repository.get(options.owner, options.chatId);
  if (!record) {
    throw new CanonicalQueueAdmissionError(
      safeError("chat_not_found", "Chat not found."),
      404,
    );
  }
  const duplicate = await options.repository.findQueuedAdmission(options.owner, options.chatId, input.clientRequestId,
    chatContextRequestHash(input));
  if (duplicate) return CanonicalChatQueueAdmissionResponseSchema.parse({ queuedTurn: duplicate.queuedTurn, queueDepth: duplicate.queueDepth, ...(duplicate.alreadyClaimed ? { alreadyClaimed: true } : {}) });
  if (input.routineCreation) {
    if (!options.beforeRoutineCreationAdmission) throw new CanonicalQueueAdmissionError(safeError("authorization_failed", "Persistent task selection is unavailable."), 400);
    await options.beforeRoutineCreationAdmission({ principal: options.principal, owner: options.owner, chatId: options.chatId, body: input, proof: options.provenance?.routineCreationProof, path: "queued-turns" });
  }
  if (!record.activeRun) {
    throw new CanonicalQueueAdmissionError(
      safeError("chat_conflict", "Queue next is available only while a Run is active.", true, ["retry"]),
      409,
    );
  }
  const ownerInput = admittedOwnerHttpInput(options.principal, options.owner, options.provenance);
  const prepared = await options.agentContext?.prepare(options.owner, options.chatId, input, ownerInput);
  const effective = { ...input, ...prepared };
  const catalog = await options.catalog.getCatalog(options.principal, effective.selection);
  const requirements = chatProviderRequirements({ ...effective, parts: prepared ? input.parts.filter((part) =>
    part.type !== "resource_reference" || !["agent", "chat"].includes(part.resource.kind)) : input.parts });
  const validated = validateChatProviderSelection({
    catalog,
    selection: effective.selection,
    ...(!prepared?.context?.agent && record.providerBinding ? { boundInstanceId: record.providerBinding.instanceId } : {}),
    requirements,
  });
  if (!validated.ok) {
    const agentModeError = validated.error.code === "capability_mismatch"
      ? unsupportedAgentPermissionMode(catalog, effective.selection, requirements, Boolean(prepared?.context?.agent))
      : null;
    throw new CanonicalQueueAdmissionError(
      agentModeError ?? validated.error,
      validated.error.code === "provider_instance_locked" ? 409 : 400,
    );
  }
  const adapter = options.adapters.get(validated.instance.driverKind);
  if (!adapter) {
    throw new CanonicalQueueAdmissionError(
      safeError("provider_unavailable", "The selected Provider cannot run yet.", false, ["select_provider"]),
      503,
    );
  }
  await options.modelHistory?.assertRun({ owner: options.owner, chatId: options.chatId, adapter });
  // Bot workspaces are assigned by bot admission on the server; a client never supplies one,
  // so no ordinary Chat can mount a bot's private files.
  if (input.executionRoot?.kind === "bot_workspace") {
    throw new CanonicalQueueAdmissionError(
      safeError("project_unavailable", "The selected workspace does not belong to this Chat's Project."),
      400,
    );
  }
  // A turn that names no root runs where the Chat was set up to run: its default worktree, else its Project.
  const rootRef = input.executionRoot ?? chatDefaultExecutionRoot(
    record,
    record.projectId && options.repository.getExecutionDefault ? await options.repository.getExecutionDefault(options.owner, options.chatId) : null,
    validated.instance.supports,
  );
  if (input.executionRoot && record.projectId
      && canonicalExecutionRootProjectId(input.executionRoot) !== record.projectId) {
    throw new CanonicalQueueAdmissionError(
      safeError("project_unavailable", "The selected workspace does not belong to this Chat's Project."),
      400,
    );
  }
  if (validated.instance.workspaceRequirement === "project_required" && rootRef === undefined) {
    throw new CanonicalQueueAdmissionError(
      safeError("project_required", "This Provider requires a Project.", false, ["return_to_project"]),
      400,
    );
  }
  let resolvedRoot: Awaited<ReturnType<ChatExecutionRootResolver["resolve"]>> | undefined;
  if (rootRef !== undefined) {
    if (!options.executionRoots) {
      throw new CanonicalQueueAdmissionError(
        safeError("project_unavailable", "The Project workspace is unavailable.", true, ["retry"]),
        503,
      );
    }
    try {
      resolvedRoot = await resolveChatTurnRoot(options.executionRoots, options.owner, rootRef, input.executionRoot === undefined);
    } catch (error: unknown) {
      console.warn(
        "[chat/queue] Execution root resolution failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
      throw new CanonicalQueueAdmissionError(
        safeError("project_unavailable", "The Project workspace is unavailable.", true, ["retry"]),
        503,
      );
    }
  }
  const context = routineCreationContext(input, prepared?.context);
  const enqueued = await options.repository.enqueueQueuedTurn(options.owner, {
    ...ownerInput,
    chatId: options.chatId,
    baseRevision: input.baseRevision,
    queuedTurnId: `qturn_${randomUUID().replaceAll("-", "")}`,
    clientRequestId: input.clientRequestId,
    requestHash: chatContextRequestHash(input),
    parts: input.parts,
    driverKind: validated.instance.driverKind,
    selection: validated.selection,
    interactionMode: effective.interactionMode,
    permissionMode: effective.permissionMode,
    ...(context ? { context } : {}),
    ...(resolvedRoot ? {
      executionRoot: resolvedRoot.ref,
      executionRootFingerprint: resolvedRoot.fingerprint,
    } : {}),
    capabilitySnapshot: {
      revision: validated.instance.catalogRevision,
      rootChat: validated.instance.supports.rootChat,
      attachments: validated.instance.supports.attachments,
      resources: validated.instance.supports.resources,
      tools: validated.instance.supports.tools,
      approvals: validated.instance.supports.approvals,
      userInput: validated.instance.supports.userInput,
      resume: validated.instance.supports.resume,
      cancellation: validated.instance.supports.cancellation,
      steering: validated.instance.supports.steering ?? "none",
      worktrees: validated.instance.supports.worktrees,
      interactionModes: validated.instance.supports.interactionModes,
      permissionModes: validated.instance.supports.permissionModes,
    },
    createdAt: options.now().toISOString(),
  });
  return CanonicalChatQueueAdmissionResponseSchema.parse({
    queuedTurn: enqueued.queuedTurn,
    queueDepth: enqueued.queueDepth,
    ...(enqueued.alreadyClaimed ? { alreadyClaimed: true } : {}),
  });
}
