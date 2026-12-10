import { randomUUID } from "node:crypto";
import type { CanonicalChatApprovalDecision } from "@matrix-os/contracts";
import type { ChatGmailConsentRequest } from "../google-data/runtime/chat-run-routes.js";
import { GMAIL_CONSENT_TITLE, gmailConsentDescription } from "../google-data/runtime/consent-notice.js";
import { CanonicalProviderRunEventSchema, type CanonicalProviderRunEvent } from "./provider-adapter.js";

const MAX_PENDING = 4;
const HUMAN_WAIT_MS = 10 * 60_000;
const PREFIX = "gmail_consent_";
interface Pending { actionDigest: string; settle(result: false | { platformApprovalProof: string }): void }

/** In-chat Gmail processing consent for harnesses whose tools run outside the Pi broker.
 * The card is the same one managed Pi shows. Approval needs the platform-issued owner
 * proof bound to the exact consent digest; the platform verifies it when recording consent. */
export function createChatGmailConsentPrompter(options: { routeLabel: string; emit(event: CanonicalProviderRunEvent): void }) {
  const pending = new Map<string, Pending>(); // max 4; settled, expired and closed entries removed
  let closed = false;
  function finish(id: string, decision: CanonicalChatApprovalDecision, result: false | { platformApprovalProof: string }) {
    const current = pending.get(id);
    if (!current) return;
    pending.delete(id);
    options.emit(CanonicalProviderRunEventSchema.parse({ type: "approval.resolved", approvalId: id, decision }));
    current.settle(result);
  }
  return {
    requestConsent(notice: ChatGmailConsentRequest, signal: AbortSignal): Promise<false | { platformApprovalProof: string }> {
      if (closed || pending.size >= MAX_PENDING || signal.aborted) return Promise.resolve(false);
      const id = `${PREFIX}${randomUUID()}`;
      return new Promise(resolve => {
        const timer = setTimeout(() => finish(id, "cancel", false), HUMAN_WAIT_MS); timer.unref?.();
        const abort = () => finish(id, "cancel", false);
        signal.addEventListener("abort", abort, { once: true });
        pending.set(id, { actionDigest: notice.actionDigest, settle: result => {
          clearTimeout(timer); signal.removeEventListener("abort", abort); resolve(result);
        } });
        options.emit(CanonicalProviderRunEventSchema.parse({ type: "approval.requested", approvalId: id, title: GMAIL_CONSENT_TITLE,
          safeDescription: gmailConsentDescription({ disclosure: notice.disclosure, expiresAt: notice.expiresAt,
            accountLabel: notice.accountLabel, routeLabel: options.routeLabel }),
          risk: "high", actionDigest: notice.actionDigest, allowedDecisions: ["approve", "decline", "cancel"] }));
      });
    },
    has: (id: string) => id.startsWith(PREFIX) && pending.has(id),
    async submit(id: string, decision: CanonicalChatApprovalDecision, provenance?: { platformApprovalProof?: string; actionDigest?: string }) {
      const current = pending.get(id);
      if (!current) throw new Error("Approval unavailable");
      if (decision !== "approve") { finish(id, decision, false); return; }
      const proof = provenance?.platformApprovalProof;
      // An approval must carry the owner proof for this exact consent; anything else leaves the card open.
      if (!proof || proof.length > 1500 || provenance?.actionDigest !== current.actionDigest) throw new Error("Authenticated approval proof unavailable");
      finish(id, "approve", { platformApprovalProof: proof });
    },
    close() {
      closed = true;
      for (const id of [...pending.keys()]) finish(id, "cancel", false);
    },
  };
}
