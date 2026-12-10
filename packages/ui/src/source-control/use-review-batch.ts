import { useCallback, useRef, useState } from "react";
import type { AgentsClient } from "../agents/agents-client.js";

/** What the host gives Source control for 3h.4: the computer's agents client and the live agents a batch can go to. */
export interface SourceControlReview {
  client: Pick<AgentsClient, "reviewBatches">;
  agents: ReadonlyArray<{ nodeId: string; name: string; harness?: string | null }>;
}

export interface SourceControlReviewComment {
  path: string;
  line: number;
  body: string;
}

const newClientRequestId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`).replace(/[^A-Za-z0-9_-]/g, "");

/**
 * 3h.4: diff-line comments collect in one review batch. The first comment creates the batch (once, even when two
 * comments race); every comment is added to it. Closing the panel forgets the batch, so the next comment starts a new one.
 */
export function useReviewBatch(review: SourceControlReview | undefined, title: string) {
  const [batch, setBatch] = useState<{ id: string; revision: number } | null>(null);
  const creating = useRef<Promise<string> | null>(null);
  const client = review?.client;

  const addComment = useCallback(async (comment: SourceControlReviewComment) => {
    if (!client) throw new Error("review_unavailable");
    let batchId = batch?.id;
    if (!batchId) {
      creating.current ??= client.reviewBatches.create({ title: title.slice(0, 120) || "Review", clientRequestId: newClientRequestId() })
        .then((created) => created.id);
      try {
        batchId = await creating.current;
      } catch (error: unknown) {
        creating.current = null;
        throw error;
      }
    }
    const next = await client.reviewBatches.add(batchId, [{ kind: "diff", path: comment.path, line: comment.line, body: comment.body }]);
    setBatch({ id: next.id, revision: next.revision });
  }, [batch?.id, client, title]);

  const close = useCallback(() => {
    creating.current = null;
    setBatch(null);
  }, []);

  return { batchId: batch?.id ?? null, revision: batch?.revision ?? 0, addComment: client ? addComment : undefined, close };
}
