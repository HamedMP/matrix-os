import { z } from "zod/v4";

/**
 * `GET /api/system/capacity` (spec 2792 LC-24, Figma L13.4 3187:147766):
 * memory used against the computer's limit, from the cgroup when there is
 * one. Sessions and idle sessions come from WS-4 and are null until it
 * provides them, never a guessed 0.
 */
export const COMPUTER_FULL_RATIO = 0.95;
export const IDLE_SESSION_AFTER_MS = 60 * 60_000;

export const SystemCapacitySchema = z.object({
  memoryUsedMiB: z.number().int().min(0),
  memoryTotalMiB: z.number().int().min(1),
  source: z.enum(["cgroup", "host"]),
  sessions: z.number().int().min(0).nullable(),
  idleSessions: z.array(z.object({
    ref: z.string().min(1).max(128),
    label: z.string().min(1).max(64),
    idleSince: z.iso.datetime(),
  }).strict()).max(50).nullable(),
  observedAt: z.iso.datetime(),
}).strict();
export type SystemCapacity = z.infer<typeof SystemCapacitySchema>;

export function isComputerFull(capacity: Pick<SystemCapacity, "memoryUsedMiB" | "memoryTotalMiB">): boolean {
  return capacity.memoryUsedMiB >= capacity.memoryTotalMiB * COMPUTER_FULL_RATIO;
}

/** "31.2 of 32 GB": one decimal for used, whole for the limit when exact. */
export function memoryUsageLabel(capacity: Pick<SystemCapacity, "memoryUsedMiB" | "memoryTotalMiB">): string {
  const used = capacity.memoryUsedMiB / 1024;
  const total = capacity.memoryTotalMiB / 1024;
  const totalText = Number.isInteger(total) ? String(total) : total.toFixed(1);
  return `${used.toFixed(1)} of ${totalText} GB`;
}
