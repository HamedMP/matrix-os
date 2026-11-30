"use client";

import { CollaborationIdSchema, CollaborationMemberSchema, CollaborationScopeSchema } from "@matrix-os/contracts";
import { ChatCollaboratorsDialog, type CollaborationDirectApi } from "@matrix-os/ui";
import { useEffect, useState } from "react";
import { z } from "zod/v4";
import { shellApi } from "@/api/http";
import { collaborationRuntimeFromSystemInfo, createShellCollaborationApi, releaseShellCollaborationApi } from "@/lib/collaboration";

const ShareResponse = z.strictObject({ scopeId: CollaborationIdSchema });
const Members = z.strictObject({ members: z.array(CollaborationMemberSchema).max(8) });

async function readAccess(api: CollaborationDirectApi, scopeId: string, boardId: string) {
  const base = `/api/collaboration/scopes/${scopeId}`;
  const [summary, listing] = await Promise.all([api.get(base), api.get(`${base}/members`)]);
  const scope = CollaborationScopeSchema.parse(summary);
  if (scope.role !== "owner" || scope.kind !== "whiteboard" || scope.resourceId !== boardId) throw new Error("Whiteboard access unavailable");
  return { scope, members: Members.parse(listing).members };
}

async function openBoardShare(api: CollaborationDirectApi, boardId: string, organizationId: string, signal: AbortSignal) {
  const { runtimeId } = collaborationRuntimeFromSystemInfo(await shellApi.get("/api/system/info"));
  signal.throwIfAborted();
  if (!runtimeId) throw new Error("Whiteboard collaboration unavailable");
  const path = `/api/collaboration/runtimes/${encodeURIComponent(runtimeId)}/whiteboards`;
  const { scopeId } = ShareResponse.parse(await api.direct.requestOwnerRuntime(runtimeId, organizationId, path, { boardId, organizationId }));
  signal.throwIfAborted();
  return readAccess(api, scopeId, boardId);
}

export function WhiteboardShareDialog({ boardId, organizationId, origin, onClose }: {
  boardId: string; organizationId: string; origin: string; onClose(): void;
}) {
  const [state, setState] = useState<({ api: CollaborationDirectApi } & Awaited<ReturnType<typeof readAccess>>) | "error" | null>(null);
  useEffect(() => {
    const api = createShellCollaborationApi(origin);
    const controller = new AbortController();
    void openBoardShare(api, boardId, organizationId, controller.signal)
      .then((access) => { if (!controller.signal.aborted) setState({ api, ...access }); })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[whiteboard] sharing unavailable", error instanceof Error ? error.name : "UnknownError");
        setState("error");
      });
    return () => { controller.abort(); releaseShellCollaborationApi(api); };
  }, [boardId, organizationId, origin]);

  if (state && state !== "error") return <ChatCollaboratorsDialog api={state.api} scope={state.scope} members={state.members}
    onRefresh={() => readAccess(state.api, state.scope.id, boardId)} onClose={onClose} />;
  return <div className="flex items-center gap-3 border-b bg-background p-3 text-sm">
    {state === "error" ? <p role="alert">Whiteboard sharing is unavailable. Try again.</p> : <p role="status">Opening sharing controls…</p>}
    <button type="button" className="ml-auto rounded-md border px-2 py-1" onClick={onClose}>Close</button>
  </div>;
}
