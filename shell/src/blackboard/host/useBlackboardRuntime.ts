"use client";

/**
 * Wires the blackboard's moving parts for one surface: the `/ws/blackboard`
 * socket, the view document and the compose client. Socket frames reach the
 * document (`view.patched`), the space query (`space.patched`, `view.created`,
 * `view.deleted`), the owner's blocks (`blocks.changed`) and, after a reconnect, a refetch of the open view whose
 * revision may have moved. A committed turn reloads the space and the view
 * before its draft is dropped, so the board never flashes the old copy.
 */
import { useEffect, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { applyPatchWithInverse, PatchError, type BlackboardView } from "@matrix-os/contracts/blackboard";
import { ComposeClient } from "../compose/client";
import { PublishClient } from "../compose/publish";
import { createBlackboardSocket, type BlackboardSocket } from "../compose/socket";
import type { ComposeDraft } from "../compose/store";
import { createViewDocument, type ViewDocument } from "./document";
import { useBlackboardHost } from "./host-context";
import { spaceKey } from "./useBoard";
import { ownerBlocksKey } from "./useOwnerBlocks";

export interface BlackboardRuntime {
  socket: BlackboardSocket;
  doc: ViewDocument;
  compose: ComposeClient;
  publish: PublishClient;
}

/** What a brand-new view starts as (the gateway's `emptyView`), so a first turn's draft can be drawn. */
function emptyView(id: string): BlackboardView {
  return { id, kind: "app", name: "New view", apps: [], sources: {}, root: { id: "n_root", type: "layout.stack", children: [] } };
}

/** The view with the running turn's draft ops on top, when they apply. */
export function drawnView(view: BlackboardView | null, draft: ComposeDraft | null): { view: BlackboardView | null; drafted: boolean } {
  if (!draft) return { view, drafted: false };
  const base = view ?? emptyView(draft.viewId);
  if (base.id !== draft.viewId) return { view, drafted: false };
  try {
    return { view: applyPatchWithInverse(base, draft.ops).document, drafted: true };
  } catch (error) {
    if (!(error instanceof PatchError)) throw error;
    return { view, drafted: false };
  }
}

function createRuntime(gatewayUrl: string, socketUrl: () => Promise<string>, queryClient: QueryClient): BlackboardRuntime {
  const socket = createBlackboardSocket(socketUrl);
  const doc = createViewDocument({ gatewayUrl });
  const compose = new ComposeClient({
    gatewayUrl,
    socket,
    async onCommitted(viewId) {
      await queryClient.invalidateQueries({ queryKey: spaceKey(gatewayUrl) });
      const open = doc.store.getState().viewId;
      if (open === viewId) await doc.refresh();
      else if (open === null) await doc.open(viewId);
    },
  });
  return { socket, doc, compose, publish: new PublishClient({ gatewayUrl, socket }) };
}

export function useBlackboardRuntime(gatewayUrl: string): BlackboardRuntime {
  const queryClient = useQueryClient();
  const { socketUrl } = useBlackboardHost();
  const [runtime] = useState(() => createRuntime(gatewayUrl, socketUrl, queryClient));

  useEffect(() => {
    const { socket, doc, compose, publish } = runtime;
    const unlisten = socket.listen((event) => {
      if (event.kind === "open") {
        void doc.refresh();
        return;
      }
      if (event.kind !== "frame") return;
      const { frame } = event;
      if (frame.type === "view.patched") doc.remote(frame);
      else if (frame.type === "space.patched" || frame.type === "view.created" || frame.type === "view.deleted") {
        void queryClient.invalidateQueries({ queryKey: spaceKey(gatewayUrl) });
      } else if (frame.type === "blocks.changed") {
        void queryClient.invalidateQueries({ queryKey: ownerBlocksKey(gatewayUrl) });
      }
    });
    compose.start();
    publish.start();
    socket.start();
    return () => {
      unlisten();
      compose.dispose();
      publish.dispose();
      doc.dispose();
      socket.close();
    };
  }, [runtime, queryClient, gatewayUrl]);

  return runtime;
}
