import type { BrainSourceKind } from "@matrix-os/contracts/brain";
import { awaitBrainOperation } from "../abort.js";

export const BRAIN_GOOGLE_PURPOSE = "brain_personal_index";
export const GOOGLE_CALL_MS = 10_000;

/** The shared Google-data provider revokes only the identified owner's original Brain consent. */
export type BrainGoogleRevoke = (subject: {
  ownerId: string; kind: BrainSourceKind; purpose: typeof BRAIN_GOOGLE_PURPOSE; connectionId: string; consentId: string;
}, signal: AbortSignal) => Promise<void>;

export function googleCall<T>(lifetime: AbortSignal, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(GOOGLE_CALL_MS)]);
  return awaitBrainOperation(signal, () => operation(signal));
}
