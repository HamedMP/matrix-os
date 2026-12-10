import type { MatrixClient } from "@matrix-os/client";
import { ReviewBatchResponseSchema, type ReviewBatch } from "@matrix-os/contracts/agents-orchestration";
import { create } from "zustand";
import { fixtureActive } from "@/platform/launch";
import { gatewayJson } from "./api";
import { FIXTURE_REPO } from "./fixture";
import type { RepoRef } from "./types";

/**
 * 3h.4 Batched review comments: comments on diff lines collect into one draft per repo, then go to one or
 * more agents in a single batch (`/api/agents/review-batches` → comments → send). After sending, the card
 * polls the batch so "addressed by <agent> in <commit>" shows as agents fix things.
 */
export interface DraftComment { id: string; path: string; line: number; body: string }

interface ReviewState {
  drafts: Record<string, DraftComment[]>;
  /** Sent batch per repo (shown until dismissed). */
  sent: Record<string, ReviewBatch>;
  /** Line being commented: `${path}:${line}`. */
  composing: Record<string, string | null>;
  add(key: string, comment: Omit<DraftComment, "id">): void;
  remove(key: string, id: string): void;
  setComposing(key: string, at: string | null): void;
  setSent(key: string, batch: ReviewBatch | null): void;
}

const MAX_DRAFT = 100;
let counter = 0;

/** DESIGN FIXTURE (`?fixture=figma&review=1`, dev only): the three comments on Figma 3h.4's card. */
function fixtureDrafts(): Record<string, DraftComment[]> {
  if (!import.meta.env.DEV || !fixtureActive("figma") || typeof location === "undefined" || new URLSearchParams(location.search).get("review") !== "1") return {};
  const T = "packages/gateway/src/terminal";
  return {
    [`${FIXTURE_REPO.computer}:${FIXTURE_REPO.slug}`]: [
      { id: "f1", path: `${T}/reconnect.ts`, line: 41, body: "Use the AbortSignal for the listener too" },
      { id: "f2", path: `${T}/reconnect.ts`, line: 43, body: "Name the 2000ms constant" },
      { id: "f3", path: "docs/dev/releases.md", line: 12, body: "Mention the soak test in the checklist" },
    ],
  };
}

export const useReview = create<ReviewState>((set, get) => ({
  drafts: fixtureDrafts(),
  sent: {},
  composing: {},
  add(key, comment) {
    const current = get().drafts[key] ?? [];
    if (current.length >= MAX_DRAFT) return;
    set({ drafts: { ...get().drafts, [key]: [...current, { ...comment, body: comment.body.slice(0, 2000), id: `c${Date.now().toString(36)}${++counter}` }] } });
  },
  remove(key, id) { set({ drafts: { ...get().drafts, [key]: (get().drafts[key] ?? []).filter((comment) => comment.id !== id) } }); },
  setComposing(key, at) { set({ composing: { ...get().composing, [key]: at } }); },
  setSent(key, batch) {
    const sent = { ...get().sent };
    if (batch) sent[key] = batch;
    else delete sent[key];
    set({ sent });
  },
}));

const requestId = () => `rb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

/** Sends the repo's draft to the chosen agents as one batch; the draft clears only after the send succeeds. */
export async function sendBatch(client: MatrixClient, repo: RepoRef, key: string, nodeIds: readonly string[], title: string): Promise<ReviewBatch> {
  const comments = useReview.getState().drafts[key] ?? [];
  if (!comments.length || !nodeIds.length) throw new Error("nothing to send");
  if (fixtureActive("figma")) {
    // FIXTURE: the Figma card's sent state, no request.
    const batch: ReviewBatch = {
      id: "00000000-0000-4000-8000-000000000001", title, state: "sent", revision: 1,
      comments: comments.map((comment, index) => ({ id: `00000000-0000-4000-8000-00000000010${index}`, kind: "diff", path: comment.path, line: comment.line, endLine: null, body: comment.body, addressedBy: null, addressedCommit: null, addressedAt: null })),
      recipients: nodeIds.map((nodeId) => ({ nodeId, name: nodeId, state: "delivered" })),
      counts: { total: comments.length, addressed: 0 },
    };
    useReview.getState().setSent(key, batch);
    useReview.setState({ drafts: { ...useReview.getState().drafts, [key]: [] } });
    return batch;
  }
  const batch = await sendComments(client, repo, comments, nodeIds, title);
  useReview.getState().setSent(key, batch);
  useReview.setState({ drafts: { ...useReview.getState().drafts, [key]: [] } });
  return batch;
}

/** Create → add comments → send, on the repo's computer. Also used by Tests & CI ("Send failures to…"). */
export async function sendComments(
  client: MatrixClient,
  repo: RepoRef,
  comments: ReadonlyArray<{ path: string; line?: number | null; body: string }>,
  nodeIds: readonly string[],
  title: string,
): Promise<ReviewBatch> {
  const created = await gatewayJson(client, repo.computer, "/api/agents/review-batches", ReviewBatchResponseSchema, {
    method: "POST", body: { title: title.slice(0, 120), clientRequestId: requestId() },
  });
  const id = encodeURIComponent(created.batch.id);
  await gatewayJson(client, repo.computer, `/api/agents/review-batches/${id}/comments`, ReviewBatchResponseSchema, {
    method: "POST",
    body: { comments: comments.slice(0, 100).map((comment) => ({ kind: "diff", path: comment.path, ...(comment.line ? { line: comment.line } : {}), body: comment.body.slice(0, 2000) })) },
  });
  const sent = await gatewayJson(client, repo.computer, `/api/agents/review-batches/${id}/send`, ReviewBatchResponseSchema, {
    method: "POST", body: { nodeIds: [...nodeIds].slice(0, 20) },
  });
  return sent.batch;
}

export async function refreshBatch(client: MatrixClient, repo: RepoRef, key: string): Promise<void> {
  const current = useReview.getState().sent[key];
  if (!current || fixtureActive("figma")) return;
  const result = await gatewayJson(client, repo.computer, `/api/agents/review-batches/${encodeURIComponent(current.id)}`, ReviewBatchResponseSchema);
  if (useReview.getState().sent[key]?.id === current.id) useReview.getState().setSent(key, result.batch);
}
