import type { ComputerBinding } from "../computers/computer-binding.js";

export interface FirstRunProviderConsentAttempt {
  offerId: string;
  loginIds: readonly string[];
  idempotencyKey: string;
}

type ConsentProvider = { loginId: string; label: string };
type ConsentScope = Pick<ComputerBinding, "computerId" | "kind" | "target">;
export type FirstRunProviderConsentOutcome = "adopted" | "unavailable" | "review_required";
export type FirstRunProviderConsentResult =
  | { state: "pending" | "review_required" }
  | { state: "settled"; results: readonly { loginId: string; status: FirstRunProviderConsentOutcome }[] };

interface PendingConsent {
  readonly scope: ConsentScope;
  readonly input: FirstRunProviderConsentAttempt;
  readonly providers: readonly ConsentProvider[];
}

export function consentForBinding(pending: readonly PendingConsent[], binding: ConsentScope) {
  const { ownerId, machineId, runtimeSlot } = binding.target;
  return pending.find(({ scope: original }) => original.computerId === binding.computerId
    && original.kind === binding.kind && original.target.ownerId === ownerId
    && original.target.machineId === machineId && original.target.runtimeSlot === runtimeSlot);
}

export interface FirstRunProviderConsentStore {
  current(): readonly PendingConsent[];
  subscribe(listener: () => void): () => void;
  begin(consent: PendingConsent): boolean;
  finish(consent: PendingConsent): void;
}

const MAX_PENDING_CONSENTS = 8;

/** Keep this store at the onboarding host's lifetime if the host remounts the logins step. */
export function createFirstRunProviderConsentStore(): FirstRunProviderConsentStore {
  let pending: readonly PendingConsent[] = [];
  const listeners: (() => void)[] = [];
  function publish(next: readonly PendingConsent[]) {
    pending = next;
    for (const listener of [...listeners]) listener();
  }
  return {
    current: () => pending,
    subscribe(listener) {
      listeners.push(listener);
      return () => { const index = listeners.indexOf(listener); if (index >= 0) listeners.splice(index, 1); };
    },
    begin(consent) {
      // Keep uncertain actions recoverable. A new consent waits if the session has no room.
      if (pending.length >= MAX_PENDING_CONSENTS || consentForBinding(pending, consent.scope)) return false;
      publish([...pending, consent]);
      return true;
    },
    finish(consent) {
      if (pending.includes(consent)) publish(pending.filter(candidate => candidate !== consent));
    },
  };
}
