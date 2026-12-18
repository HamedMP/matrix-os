/**
 * `GET /api/blackboard/compose/:turnId`, read defensively: the polling
 * fallback when the socket is not there. Bounded, and null for anything else.
 */
import { z } from "zod/v4";
import { ViewIdSchema } from "@matrix-os/contracts/blackboard";

const SnapshotSchema = z.object({
  status: z.enum(["running", "waiting", "done", "failed", "stopped"]),
  viewId: ViewIdSchema.optional(),
  revision: z.int().min(1).nullable().optional(),
  summary: z.string().max(2_000).optional(),
  reply: z.string().max(20_000).optional(),
  error: z.object({ message: z.string().max(500) }).optional(),
  question: z.object({
    questionId: z.string().regex(/^q_[a-f0-9]{16}$/),
    text: z.string().max(300),
    options: z.array(z.string().max(120)).max(8),
  }).optional(),
});

export interface TurnSnapshot {
  status: "running" | "waiting" | "done" | "failed" | "stopped";
  viewId: string | null;
  revision: number | null;
  /** What the owner sees when the turn is done: its summary, or Matrix's reply when nothing changed. */
  summary: string;
  /** The failure message, still to be checked against the allowlist. */
  message: string | null;
  question: { questionId: string; text: string; options: string[] } | null;
}

export function readSnapshot(body: unknown): TurnSnapshot | null {
  const parsed = SnapshotSchema.safeParse(body);
  if (!parsed.success) return null;
  const snapshot = parsed.data;
  return {
    status: snapshot.status,
    viewId: snapshot.viewId ?? null,
    revision: snapshot.revision ?? null,
    summary: snapshot.summary || snapshot.reply?.slice(0, 2_000) || "",
    message: snapshot.error?.message ?? null,
    question: snapshot.question ?? null,
  };
}
