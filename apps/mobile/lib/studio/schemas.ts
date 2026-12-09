import { z } from "zod/v4";

/** Disk shapes for the Studio launch cache (MB-S5). Parsing rejects anything stale or foreign. */
export const StudioComputerSchema = z.object({
  id: z.string().min(3).max(130),
  handle: z.string().min(1).max(64),
  slot: z.string().min(1).max(64),
  label: z.string().min(1).max(80),
  kind: z.enum(["customer", "preview", "owned", "self_hosted"]),
  availability: z.enum(["available", "starting", "unavailable"]),
  baseUrl: z.string().url().max(512),
});

export const StudioComputerListSchema = z.array(StudioComputerSchema).max(21);

export const StudioSessionSchema = z.object({
  id: z.string().min(1).max(260),
  computerId: z.string().min(3).max(130),
  kind: z.enum(["terminal", "chat", "agent"]),
  name: z.string().min(1).max(512),
  agent: z.string().max(80).optional(),
  project: z.string().max(160).optional(),
  status: z.enum(["working", "needs_you", "done", "failed", "idle", "offline"]),
  revision: z.number().int().min(0).optional(),
  lastActivityAt: z.number().int().optional(),
});

export const ComputerSummarySchema = z.object({
  computerId: z.string().min(3).max(130),
  running: z.number().int().min(0),
  needsYou: z.number().int().min(0),
  sessions: z.array(StudioSessionSchema).max(10_000),
  asOf: z.number().int(),
});
