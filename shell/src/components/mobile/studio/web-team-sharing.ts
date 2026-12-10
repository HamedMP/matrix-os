import {
  CollaborationDiscoveryResponseSchema,
  CollaborationIdSchema,
  CollaborationRevisionSchema,
} from "@matrix-os/contracts";
import { MOBILE_SHARING_ERRORS, type MobileDiscoveryItem, type MobileInvitationDecision } from "@matrix-os/contracts/mobile";
import type { CollaborationApi } from "@matrix-os/ui";

/**
 * ENG-767 §19 on Web Mobile: the only collaboration calls a phone makes. Directory reads
 * (hydrated from each owner home by the direct API) and the invitation decisions; no
 * content, discussion, AI, terminal or member write is reachable from here. The read-only
 * reader for opening a share waits on WS-15's signed `read_only_v1` binding.
 */
export interface WebMobileTeamSharing {
  inbox(): Promise<MobileDiscoveryItem[]>;
  shared(): Promise<MobileDiscoveryItem[]>;
  decide(decision: MobileInvitationDecision, choice: "accept" | "decline", clientRequestId: string): Promise<void>;
}

async function readDirectory(api: Pick<CollaborationApi, "get">, path: "inbox" | "shared"): Promise<MobileDiscoveryItem[]> {
  const page = CollaborationDiscoveryResponseSchema.parse(await api.get(`/api/collaboration/${path}`));
  return page.items;
}

export function createWebMobileTeamSharing(api: Pick<CollaborationApi, "get" | "post">): WebMobileTeamSharing {
  return {
    inbox: () => readDirectory(api, "inbox"),
    shared: () => readDirectory(api, "shared"),
    async decide(decision, choice, clientRequestId) {
      if (decision.kind === "grant") {
        // No grant-bound decline route yet (WS-11/WS-15): phones offer Accept only.
        if (choice === "decline") throw new Error(MOBILE_SHARING_ERRORS.grantDecline);
        const scopeId = CollaborationIdSchema.parse(decision.scopeId);
        const grantId = CollaborationIdSchema.parse(decision.grantId);
        await api.post(`/api/collaboration/scopes/${scopeId}/grants/${grantId}/accept`, {});
        return;
      }
      const invitationId = CollaborationIdSchema.parse(decision.invitationId);
      await api.post(`/api/collaboration/invitations/${invitationId}/${choice}`, {
        clientRequestId: CollaborationIdSchema.parse(clientRequestId),
        expectedRevision: CollaborationRevisionSchema.parse(decision.expectedRevision),
      });
    },
  };
}
