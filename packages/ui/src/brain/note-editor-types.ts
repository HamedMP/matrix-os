import type { BrainNote } from "@matrix-os/contracts/brain";
export type { BrainSaveState } from "./brain-store.js";

export interface BrainConflictErrorLike {
  current: BrainNote | null;
}
