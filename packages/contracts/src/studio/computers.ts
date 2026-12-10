import { z } from "zod/v4";
import { StudioComputerIdSchema } from "#studio/computer-id";

/**
 * Studio shows the platform's fixed computer labels ("Main Computer", "Preview Computer", …) in sentence case,
 * as Figma does; a name the owner chose is shown as typed.
 */
export function displayComputerName(label: string): string {
  return /^(Main|Preview|Additional|Own|This) Computer$/.test(label) ? label.replace(/ Computer$/, " computer") : label;
}

export const STUDIO_CONNECTIONS = ["connected", "reconnecting", "offline", "signed-out", "unavailable"] as const;
export type StudioConnection = (typeof STUDIO_CONNECTIONS)[number];

const Count = z.number().int().min(0).max(10_000);

/** `studio.computerSummary` output (spec 2781 §5). Counts only; no paths, no output. */
export const StudioComputerSummarySchema = z.strictObject({
  revision: z.number().int().min(0),
  generatedAt: z.string().datetime(),
  terminals: z.strictObject({ total: Count, working: Count, needsYou: Count, failed: Count }),
  chats: z.strictObject({ working: Count, needsYou: Count }),
  ports: z.number().int().min(0).max(256),
  version: z.string().max(64).regex(/^[0-9A-Za-z.+_-]*$/),
});
export type StudioComputerSummary = z.infer<typeof StudioComputerSummarySchema>;

export const StudioComputerSchema = z.strictObject({
  id: StudioComputerIdSchema,
  kind: z.enum(["local", "ssh", "matrix"]),
  matrixKind: z.enum(["customer", "preview", "owned"]).optional(),
  label: z.string().min(1).max(64),
  connection: z.enum(STUDIO_CONNECTIONS),
  retry: z.strictObject({ attempt: z.number().int().min(1).max(5) }).optional(),
  route: z.enum(["direct", "tunnel", "relay", "gateway"]).optional(),
  observedAt: z.string().datetime(),
  lastSeenAt: z.string().datetime().optional(),
});
export type StudioComputer = z.infer<typeof StudioComputerSchema>;

/**
 * The inventory entry Studio reads from `client.computers.list()`. Tolerant (`.passthrough` of unknown
 * fields is not kept, but unknown fields such as a future `lastSeenAt` never fail the parse), unlike the
 * strict `MatrixComputerSchema`, so a newer platform never blanks an older client's list (§5 expand).
 */
export const StudioInventoryEntrySchema = z.object({
  runtimeSlot: z.string().min(1).max(32).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/),
  label: z.string().min(1).max(64),
  kind: z.enum(["customer", "preview", "owned"]),
  availability: z.string().max(32).optional(),
  versionLabel: z.string().max(64).optional(),
  lastSeenAt: z.string().datetime().optional(),
});
export type StudioInventoryEntry = z.infer<typeof StudioInventoryEntrySchema>;

/** One terminal or chat a computer reports for the tree (bounded; WS-2 `terminal.tabs.list`). */
export const StudioSessionLiteSchema = z.strictObject({
  id: z.string().min(1).max(128),
  title: z.string().max(256),
  kind: z.enum(["terminal", "chat"]),
  status: z.enum(["working", "needs-you", "done", "failed", "idle"]),
  group: z.string().max(128),
});
export type StudioSessionLite = z.infer<typeof StudioSessionLiteSchema>;
export const STUDIO_MAX_SESSIONS_PER_COMPUTER = 500;
