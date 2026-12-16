/**
 * What a compose turn shows in the host: the composer phase, an open
 * `compose.ask` question, the turn's draft ops, an open trust prompt and the
 * last saved turn (what Undo reverts). All
 * plain data; the compose client is the only writer.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { JsonPatchOp } from "@matrix-os/contracts/blackboard";
import type { ComposeAsk, ComposerPhase, TrustRequest } from "../host/types";

/** Draft ops are applied to a local copy only; nothing is saved until `compose.done`. */
export interface ComposeDraft {
  turnId: string;
  viewId: string;
  ops: readonly JsonPatchOp[];
}

/** The last turn that saved something, until the next turn starts or it is undone. */
export interface ComposeCommit {
  turnId: string;
  viewId: string;
  /** The view's new revision; null when the turn changed only the space. */
  revision: number | null;
}

export interface ComposeState {
  phase: ComposerPhase;
  ask: ComposeAsk | null;
  draft: ComposeDraft | null;
  /** The prompt on screen; more wait in `trustQueue`. */
  trust: TrustRequest | null;
  trustQueue: readonly TrustRequest[];
  committed: ComposeCommit | null;
}

export type ComposeStore = StoreApi<ComposeState>;

export const IDLE_STATE: ComposeState = { phase: { kind: "idle" }, ask: null, draft: null, trust: null, trustQueue: [], committed: null };

export function createComposeStore(): ComposeStore {
  return createStore<ComposeState>(() => IDLE_STATE);
}
