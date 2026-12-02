import { randomUUID } from "node:crypto";
import type { z } from "zod/v4";
import { TerminalFrameQueue, type TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import type { TerminalRef, TerminalTabClientFrameSchema } from "@matrix-os/contracts";
import type { ChatRepository } from "../chat/repository.js";
import { hasActiveWorkspaceSessionForTerminalRef } from "../agent-session-manager.js";
import { resolveTerminalAttachmentMode, terminalAttachmentAllowsFrame, type createSessionRuntimeBridge } from "../session-runtime-bridge.js";
import { terminalFrameForInputCapabilities } from "../terminal-input-capabilities.js";
import { createTerminalSizeLease } from "../terminal-size-lease.js";
import type { createTerminalLiveOwnership } from "../terminal-live-ownership.js";
import { terminalResourceOwnerId, terminalRuntimeRefAccess, type createTerminalWorkspaceProjectAdmission } from "../shell/index.js";
import type { RequestPrincipal } from "../request-principal.js";
import type { TerminalInputActivity } from "../terminal-agent/input-activity.js";

export type TerminalTabClientFrame = z.infer<typeof TerminalTabClientFrameSchema>;
export type TerminalTabClientKind = "browser" | "canvas" | "desktop" | "electron" | "mobile" | "cli" | "app";

/** Lifecycle metadata only: the session has no way to report terminal input or output. */
export interface TerminalTabTelemetry {
  attachRequest(properties: { client: TerminalTabClientKind; mode: "hard" | "soft" }): void;
  inputOverflow(properties: { client: TerminalTabClientKind }): void;
  runtimeError(properties: { client: TerminalTabClientKind }): void;
  close(properties: { client: TerminalTabClientKind }): void;
}

export interface TerminalTabSessionDeps {
  homePath: string;
  terminalWorkspaceRuntime: TerminalRuntimeSocketClient;
  terminalLiveOwnership: ReturnType<typeof createTerminalLiveOwnership>;
  workspaceSessionRuntimeBridge: ReturnType<typeof createSessionRuntimeBridge>;
  terminalRuntimeOwnerIds: readonly string[];
  chatRepository: ChatRepository | null;
  terminalWorkspaceProjectAdmission: ReturnType<typeof createTerminalWorkspaceProjectAdmission>;
  /** Records human keystrokes so automated sends wait for an unfinished draft. */
  terminalInputActivity?: TerminalInputActivity;
  telemetry: TerminalTabTelemetry;
  logBestEffortFailure(context: string, error: unknown): void;
  logUnexpectedWsSendFailure(context: string, error: unknown): void;
}

/** Values the transport has already authenticated and validated. */
export interface TerminalTabRequest {
  principal: RequestPrincipal;
  previewOwnerId?: string;
  terminalRef: TerminalRef;
  client: TerminalTabClientKind;
  lease?: "exclusive" | "observe";
  cols: number;
  rows: number;
  fromSeq: number;
  chatId?: string;
  attachmentToken?: string;
  binaryInput: boolean;
  nativeScroll: boolean;
}

export interface TerminalTabSink {
  send(frame: object): void;
  close(code?: number, reason?: string): void;
}

export interface TerminalTabSession {
  /** Accepts frames immediately; they wait in a bounded queue until the attach completes. */
  receive(frame: TerminalTabClientFrame): void;
  /** Releases the lease, queue and stream. Transports must call it once their peer is gone, including after `sink.close`. */
  close(): void;
}

/** Authorize and attach one viewer to a terminal tab, independent of the transport carrying its frames. */
export function createTerminalTabSession(
  deps: TerminalTabSessionDeps,
  request: TerminalTabRequest,
  sink: TerminalTabSink,
): TerminalTabSession {
  const {
    homePath, terminalWorkspaceRuntime, terminalLiveOwnership, workspaceSessionRuntimeBridge,
    terminalRuntimeOwnerIds, chatRepository, terminalWorkspaceProjectAdmission, terminalInputActivity,
    telemetry, logBestEffortFailure, logUnexpectedWsSendFailure,
  } = deps;
  const { principal, previewOwnerId, terminalRef, client } = request;
  const ownershipViewerId = randomUUID();
  let stream: ReturnType<TerminalRuntimeSocketClient["attach"]> | null = null;
  let attachmentMode: "owner" | "observe" | null = null;
  let ownershipKey: string | null = null;
  let closed = false;

  const inputQueue = new TerminalFrameQueue({
    onOverflow: () => {
      telemetry.inputOverflow({ client });
      closed = true;
      sink.close(1013, "Terminal input queue full");
    },
    onError: (error) => {
      logBestEffortFailure("Terminal tab mutation authorization failed", error);
      if (!closed) {
        try {
          sink.send({ type: "error", code: "authorization_failed", message: "Terminal operation unavailable" });
        } catch (sendError: unknown) {
          logUnexpectedWsSendFailure("Terminal tab WebSocket error send failed", sendError);
        }
        closed = true;
        sink.close();
      }
    },
  });

  const authorizeChatBinding = async (
    refAccess: Awaited<ReturnType<typeof terminalRuntimeRefAccess>>,
    resourceOwnerId: string,
    refKey: string,
  ) => {
    if (request.chatId) {
      if (!chatRepository) throw new Error("Terminal attachment authorization unavailable");
      const binding = await chatRepository.getTerminalBinding(
        { type: "personal", ownerId: principal.userId },
        request.chatId,
        refKey,
      );
      if (!binding) throw new Error("Chat terminal attachment denied");
      return;
    }
    if (refAccess === "chat_required") throw new Error("Chat terminal attachment requires Chat context");
    if (refAccess === "repository_required" && !chatRepository) {
      throw new Error("Terminal attachment authorization unavailable");
    }
    if (chatRepository) {
      const bound = await chatRepository.listBoundTerminalSessionIds(
        { type: "personal", ownerId: resourceOwnerId },
        [refKey],
      );
      if (bound.includes(refKey)) throw new Error("Chat terminal attachment requires Chat context");
    }
  };

  const attach = async () => {
    const resourceOwnerId = terminalResourceOwnerId(principal, previewOwnerId);
    const refAccess = await terminalRuntimeRefAccess(
      principal,
      terminalRuntimeOwnerIds,
      terminalWorkspaceRuntime,
      terminalRef,
      previewOwnerId,
    );
    if (refAccess === "not_found" || refAccess === "unavailable") {
      throw new Error("Terminal runtime reference denied");
    }
    const refKey = `${terminalRef.workspaceId}:${terminalRef.tabId}`;
    await authorizeChatBinding(refAccess, resourceOwnerId, refKey);
    attachmentMode = await resolveTerminalAttachmentMode({
      ...(request.attachmentToken ? { attachmentToken: request.attachmentToken } : {}),
      ownerId: resourceOwnerId,
      terminalRef,
    }, {
      consumeSessionAttachment: workspaceSessionRuntimeBridge.consumeSessionAttachment,
      requiresAttachmentToken: (ref) => hasActiveWorkspaceSessionForTerminalRef(homePath, ref),
    });
    const sizeLease = createTerminalSizeLease(terminalRef, (frame) => { stream?.send(frame); });
    const liveKey = `${principal.userId}:${refKey}`;
    const joinLiveOwnership = () => {
      ownershipKey = liveKey;
      terminalLiveOwnership.attach({
        key: liveKey,
        viewerId: ownershipViewerId,
        exclusive: request.lease === "exclusive",
        observe: request.lease === "observe",
        onRevoked: (epoch) => {
          if (closed) return;
          try {
            sizeLease.revoke();
            sink.send({ type: "lease-revoked", terminalRef, epoch });
          } catch (error: unknown) {
            logUnexpectedWsSendFailure("Terminal ownership revocation send failed", error);
          }
        },
      });
    };
    // An app joins only once the runtime has confirmed its attach and it is still
    // admitted and open, so a failed or closed one never takes input from the current writer.
    const joinsLate = client === "app";
    const confirmed = Promise.withResolvers<void>();
    if (!joinsLate) joinLiveOwnership();
    // The peer may have left during authorization, before there was a lease for close() to release.
    if (closed) {
      terminalLiveOwnership.detach(liveKey, ownershipViewerId);
      ownershipKey = null;
      return;
    }
    const mode = client === "cli"
      && attachmentMode === "owner"
      && terminalLiveOwnership.role(liveKey, ownershipViewerId) === "writer"
      ? "hard" as const
      : "soft" as const;
    telemetry.attachRequest({ client, mode });
    stream = await terminalWorkspaceProjectAdmission.withWorkspace(
      resourceOwnerId,
      terminalRef.workspaceId,
      "run",
      async () => {
        if (joinsLate && closed) return null;
        return terminalWorkspaceRuntime.attach({
          ref: terminalRef,
          viewerId: `${client}:${randomUUID()}`,
          fromSeq: request.fromSeq,
          mode,
          size: { cols: request.cols, rows: request.rows },
          onFrame: (frame) => {
            if (closed) return;
            try {
              const capableFrame = terminalFrameForInputCapabilities(frame, request.binaryInput, request.nativeScroll);
              if (capableFrame.type === "replay-end") confirmed.resolve();
              if (capableFrame.type === "attached" && joinsLate) {
                // The role it gets once confirmed. Its input waits until then.
                sink.send({ ...capableFrame, ownership: request.lease === "exclusive" ? "writer" : "observer" });
              } else if (capableFrame.type === "attached" && ownershipKey) {
                const role = terminalLiveOwnership.role(ownershipKey, ownershipViewerId);
                const leaseEpoch = terminalLiveOwnership.leaseEpoch(ownershipKey, ownershipViewerId);
                sink.send({
                  ...capableFrame,
                  ownership: role,
                  ...(leaseEpoch === null ? {} : { leaseEpoch }),
                });
              } else {
                sink.send(capableFrame);
              }
            } catch (error: unknown) {
              logUnexpectedWsSendFailure("Terminal tab WebSocket send failed", error);
            }
          },
          onClose: () => { if (!closed) sink.close(); },
          onError: (error) => {
            telemetry.runtimeError({ client });
            logBestEffortFailure("Terminal tab runtime stream failed", error);
            if (!closed) {
              try {
                sink.send({ type: "error", code: "runtime_unavailable", message: "Terminal unavailable" });
              } catch (sendError: unknown) {
                logUnexpectedWsSendFailure("Terminal tab WebSocket error send failed", sendError);
              }
              sink.close();
            }
          },
        });
      },
    );
    if (closed || !stream) { stream?.close(); stream = null; return; }
    if (joinsLate) {
      await confirmed.promise;
      await terminalWorkspaceProjectAdmission.withWorkspace(resourceOwnerId, terminalRef.workspaceId, "run", async () => {
        if (!closed) joinLiveOwnership();
      });
      if (closed) return;
    }
    sizeLease.attached();
    inputQueue.resume(async (frame) => {
      if (closed || !stream) return;
      await terminalWorkspaceProjectAdmission.withWorkspace(
        resourceOwnerId,
        terminalRef.workspaceId,
        "run",
        async () => {
          if (closed || !stream || !attachmentMode || !ownershipKey) return;
          terminalLiveOwnership.touch(ownershipKey, ownershipViewerId);
          if (terminalLiveOwnership.role(ownershipKey, ownershipViewerId) !== "writer") sizeLease.revoke();
          const liveOwnershipAllowsFrame = frame.type === "scroll-query" || frame.type === "ping"
            || frame.type === "detach"
            || (frame.type === "resize" && frame.mode === "soft")
            || terminalLiveOwnership.allowsMutation(ownershipKey, ownershipViewerId);
          if (terminalAttachmentAllowsFrame(attachmentMode, frame) && liveOwnershipAllowsFrame) {
            stream.send(frame);
            if (frame.type === "input" || frame.type === "binary") terminalInputActivity?.record(terminalRef);
          } else {
            sink.send({ type: "error", code: "read_only", message: "Terminal is read-only" });
          }
        },
      );
    });
  };

  void attach().catch((error: unknown) => {
    logBestEffortFailure("Terminal tab authorization failed", error);
    if (!closed) {
      try {
        sink.send({ type: "error", code: "attach_failed", message: "Shell attach failed" });
      } catch (sendError: unknown) {
        logUnexpectedWsSendFailure("Terminal tab WebSocket error send failed", sendError);
      }
      sink.close();
    }
  });

  return {
    receive(frame) {
      if (!closed) inputQueue.enqueue(frame);
    },
    close() {
      if (stream) telemetry.close({ client });
      closed = true;
      inputQueue.close();
      if (ownershipKey) terminalLiveOwnership.detach(ownershipKey, ownershipViewerId);
      ownershipKey = null;
      stream?.close();
      stream = null;
    },
  };
}
