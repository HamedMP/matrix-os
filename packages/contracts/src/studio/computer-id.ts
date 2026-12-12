import { z } from "zod/v4";

/** Same rule as herdr-core machine names (`desktop/src/shared/local-terminals.ts`). */
export const STUDIO_SSH_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;
/** Same rule as `MatrixComputerRuntimeSlotSchema` (`packages/contracts/src/primitives.ts`). */
export const STUDIO_SLOT_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export const STUDIO_LOCAL_COMPUTER_ID = "local" as const;

/** `local`, `ssh:<name>` or `computer:<slot>`; the ids `use-terminal-status.ts` already uses. */
export const StudioComputerIdSchema = z.string().max(41).refine((value) => {
  if (value === STUDIO_LOCAL_COMPUTER_ID) return true;
  if (value.startsWith("ssh:")) return STUDIO_SSH_NAME_PATTERN.test(value.slice(4));
  if (value.startsWith("computer:")) {
    const slot = value.slice(9);
    return slot.length <= 32 && STUDIO_SLOT_PATTERN.test(slot);
  }
  return false;
}, "Invalid Studio computer id");
export type StudioComputerId = string & z.infer<typeof StudioComputerIdSchema>;

export type StudioComputerKind = "local" | "ssh" | "matrix";

export function studioComputerKind(id: string): StudioComputerKind | null {
  if (id === STUDIO_LOCAL_COMPUTER_ID) return "local";
  if (id.startsWith("ssh:")) return "ssh";
  if (id.startsWith("computer:")) return "matrix";
  return null;
}

export function studioComputerIdForSlot(slot: string): StudioComputerId {
  return StudioComputerIdSchema.parse(`computer:${slot}`);
}

export function studioComputerIdForSsh(name: string): StudioComputerId {
  return StudioComputerIdSchema.parse(`ssh:${name}`);
}

/** Every Studio per-computer Map is capped at 1 local + 64 SSH + 20 Matrix (spec §9). */
export const STUDIO_MAX_COMPUTERS = 85;
