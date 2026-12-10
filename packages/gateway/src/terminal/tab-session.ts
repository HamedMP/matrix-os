import { randomUUID } from "node:crypto";
import type { z } from "zod/v4";
import { APP_OS_GATEWAY_TIMEOUT_MS } from "@matrix-os/contracts/app-os";
import { TerminalFrameQueue, type TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import type { TerminalRef, TerminalTabClientFrameSchema, TerminalTabServerFrameSchema } from "@matrix-os/contracts";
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
type TerminalTabServerFrame = z.infer<typeof TerminalTabServerFrameSchema>;
export type TerminalTabClientKind = "browser" | "canvas" | "desktop" | "electron" | "mobile" | "studio" | "cli" | "app";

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
  /**
   * For app streams, whose approval can end at any time. Asked before the attach
   * and again before its confirmed attach takes the lease; both need true.
   */
  confirmLease?(): Promise<boolean>;
  /** When an app's attach must hold its lease, as `Date.now()`. By default 30 s from now. */
  readyBy?: number;
  /** For the same streams. A frame from the viewer is dropped unless this answers true right before it is used. */
  confirmInput?(): Promise<boolean>;
  /**
   * Whether the check those two answered about still counts. Asked in the same
   * turn in which the lease is taken or the frame is used; if not, they are asked again.
   */
  isConfirmed?(): boolean;
}

export interface TerminalTabSink {
  send(frame: object): void;
  close(code?: number, reason?: string): void;
}

export interface TerminalTabSession {
  /** Accepts frames immediately; they wait in a bounded queue until the attach completes. */
  receive(frame: TerminalTabClientFrame): void;
  /** Its attach is complete, refused or given up: none of it goes on after this. Never rejects. */
  settled: Promise<void>;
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
  // An app joins only once the runtime has confirmed its attach and it is still
  // admitted and open, so a failed or closed one never takes input from the current writer.
  const joinsLate = client === "app";
  const confirmed = Promise.withResolvers<void>();
  /** Only for an app: its attach failed or its runtime is gone. Its transport may close later. */
  let lost = false;
  const gone = () => closed || lost;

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

  const leaveOwnership = () => {
    if (ownershipKey) terminalLiveOwnership.detach(ownershipKey, ownershipViewerId);
    ownershipKey = null;
  };
  /** An app neither gets nor keeps the lease from here on, and what it typed is dropped. */
  const loseApp = () => {
    if (!joinsLate) return;
    lost = true;
    clearTimeout(readyTimer);
    confirmed.resolve();
    inputQueue.close();
    leaveOwnership();
  };
  const failAttach = () => {
    if (gone()) return;
    try {
      sink.send({ type: "error", code: "attach_failed", message: "Shell attach failed" });
    } catch (sendError: unknown) {
      logUnexpectedWsSendFailure("Terminal tab WebSocket error send failed", sendError);
    }
    loseApp();
    sink.close();
  };
  const readyBy = request.readyBy ?? Date.now() + APP_OS_GATEWAY_TIMEOUT_MS;
  const giveUpAttach = () => {
    logBestEffortFailure("Terminal tab attach timed out", new Error("Terminal attach not confirmed"));
    failAttach();
    stream?.close();
  };
  const readyTimer = joinsLate ? setTimeout(giveUpAttach, Math.max(0, readyBy - Date.now())) : undefined;
  readyTimer?.unref();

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
    /** What an app's next `attached` frame says about the screen. */
    let attached: Pick<Extract<TerminalTabServerFrame, { type: "attached" }>, "canonicalSize" | "nextSeq"> | null = null;
    const sendAttached = (frame: object) => {
      const role = ownershipKey ? terminalLiveOwnership.role(ownershipKey, ownershipViewerId) : "observer";
      const leaseEpoch = ownershipKey ? terminalLiveOwnership.leaseEpoch(ownershipKey, ownershipViewerId) : null;
      sink.send({ ...frame, ownership: role, ...(leaseEpoch === null ? {} : { leaseEpoch }) });
    };
    if (!joinsLate) joinLiveOwnership();
    // The peer may have left during authorization, before there was a lease for close() to release.
    if (gone()) {
      terminalLiveOwnership.detach(liveKey, ownershipViewerId);
      ownershipKey = null;
      return;
    }
    const mode = (client === "cli" || client === "studio")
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
        if (joinsLate && (gone() || (request.confirmLease && !await request.confirmLease()) || gone())) return null;
        return terminalWorkspaceRuntime.attach({
          ref: terminalRef,
          viewerId: `${client}:${randomUUID()}`,
          fromSeq: request.fromSeq,
          mode,
          size: { cols: request.cols, rows: request.rows },
          onFrame: (frame) => {
            if (gone()) return;
            try {
              const capableFrame = terminalFrameForInputCapabilities(frame, request.binaryInput, request.nativeScroll);
              if (capableFrame.type === "replay-end") confirmed.resolve();
              if (frame.type === "attached") attached = capableFrame as Omit<typeof frame, "capabilities">;
              else if (joinsLate && attached) {
                if ("canonicalSize" in frame) attached = { ...attached, canonicalSize: frame.canonicalSize };
                if ("nextSeq" in frame) attached = { ...attached, nextSeq: frame.nextSeq };
                else if ("seq" in frame) attached = { ...attached, nextSeq: Math.max(attached.nextSeq, frame.seq + 1) };
              }
              if (capableFrame.type === "attached" && (joinsLate || ownershipKey)) {
                // An app observes until its lease is claimed, and then hears of it in a second frame.
                sendAttached(capableFrame);
              } else {
                sink.send(capableFrame);
              }
            } catch (error: unknown) {
              logUnexpectedWsSendFailure("Terminal tab WebSocket send failed", error);
            }
          },
          onClose: () => {
            if (gone()) return;
            loseApp();
            sink.close();
          },
          onError: (error) => {
            if (lost) return;
            loseApp();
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
    if (gone() || !stream) { stream?.close(); stream = null; return; }
    if (joinsLate) {
      await confirmed.promise;
      if (gone()) return;
      await terminalWorkspaceProjectAdmission.withWorkspace(resourceOwnerId, terminalRef.workspaceId, "run", async () => {
        do {
          if (gone() || (request.confirmLease && !await request.confirmLease()) || gone()) return;
        } while (request.isConfirmed && !request.isConfirmed());
        // The timer can be late. Nothing is awaited from here to the claim.
        if (Date.now() >= readyBy) { giveUpAttach(); return; }
        joinLiveOwnership();
        if (attached && request.lease === "exclusive") sendAttached(attached);
      });
      if (gone()) return;
      clearTimeout(readyTimer);
    }
    sizeLease.attached();
    inputQueue.resume(async (frame) => {
      if (closed || !stream) return;
      await terminalWorkspaceProjectAdmission.withWorkspace(
        resourceOwnerId,
        terminalRef.workspaceId,
        "run",
        async () => {
          do {
            if (request.confirmInput && !await request.confirmInput()) return;
          } while (request.isConfirmed && !request.isConfirmed());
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

  const settled = attach().catch((error: unknown) => {
    logBestEffortFailure("Terminal tab authorization failed", error);
    failAttach();
  });

  return {
    settled,
    receive(frame) {
      if (!closed) inputQueue.enqueue(frame);
    },
    close() {
      if (stream) telemetry.close({ client });
      closed = true;
      clearTimeout(readyTimer);
      confirmed.resolve();
      inputQueue.close();
      leaveOwnership();
      stream?.close();
      stream = null;
    },
  };
}
