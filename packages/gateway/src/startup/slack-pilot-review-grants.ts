import { createHash } from "node:crypto";
import { BotResourceGrantListSchema } from "@matrix-os/contracts";
import { BotResourceGrantError, type BotResourceGrantService } from "../bots/resource-grant-service.js";
import { SLACK_PILOT_REVIEW_GRANT_PREFIX, type SlackPilotReviewRules } from "../slack/pilot-review-rules.js";

const label = "#tech · Review pull requests";
const candidatePrefix = "source_7ec000000000";

function candidateId(ownerId: string, agentId: string, revision: number, authority: string) {
  const fingerprint = createHash("sha256").update(JSON.stringify(["slack-pilot-review", ownerId, agentId, revision, authority])).digest("hex");
  return candidatePrefix + fingerprint.slice(0, 36);
}

function reviewGrant(routeId: string, revision: number) {
  return { id: routeId, kind: "slack_channel" as const, routeKind: "review" as const, label, revision };
}

/** Project the independent pilot review rule into the same Agent Apps controls. */
export function withSlackPilotReviewGrants(
  resources: BotResourceGrantService,
  pilot: Pick<SlackPilotReviewRules, "read" | "set">,
  afterRevoked?: (ownerId: string, chatId: string) => Promise<unknown>,
): BotResourceGrantService {
  return {
    list: resources.list,
    async listWithPilotReview(ownerId, agentId) {
      const [apps, state] = await Promise.all([
        resources.list(ownerId, agentId),
        pilot.read(ownerId, agentId).catch((error: unknown) => {
          console.warn("[slack-pilot-review] assignment unavailable:", error instanceof Error ? error.name : "UnknownError");
          return { eligible: false, rule: undefined, authority: undefined };
        }),
      ]);
      const { rule, eligible, authority } = state;
      if (rule?.enabled) return BotResourceGrantListSchema.parse({
        ...apps, grants: [...apps.grants, reviewGrant(rule.routeId, rule.revision)],
      });
      if (!eligible || !authority || apps.candidates.length >= 32) return apps;
      const candidate = { id: candidateId(ownerId, agentId, rule?.revision ?? 0, authority), kind: "slack_channel", routeKind: "review", label };
      return BotResourceGrantListSchema.parse({ ...apps, candidates: [...apps.candidates, candidate] });
    },
    async grant(ownerId, agentId, id) {
      if (!id.startsWith(candidatePrefix)) return resources.grant(ownerId, agentId, id);
      const { rule, eligible, authority } = await pilot.read(ownerId, agentId);
      const revision = rule?.revision ?? 0;
      const baseRevision = rule?.enabled ? revision - 1 : revision;
      if (!eligible || !authority || id !== candidateId(ownerId, agentId, baseRevision, authority)) throw new BotResourceGrantError("conflict");
      const saved = await pilot.set({ ownerId, agentId, enabled: true, baseRevision, expectedAuthority: authority });
      return { grant: reviewGrant(saved.routeId, saved.revision) };
    },
    async revoke(ownerId, agentId, id, baseRevision) {
      if (!id.startsWith(SLACK_PILOT_REVIEW_GRANT_PREFIX)) return resources.revoke(ownerId, agentId, id, baseRevision);
      const { rule } = await pilot.read(ownerId, agentId);
      if (!rule || rule.routeId !== id) throw new BotResourceGrantError("missing");
      const saved = await pilot.set({ ownerId, agentId, enabled: false, baseRevision });
      try {
        await afterRevoked?.(ownerId, saved.chatId);
      } catch (error: unknown) {
        console.warn("[slack-pilot-review] revoked job cleanup unavailable:", error instanceof Error ? error.name : "UnknownError");
      }
      return { grantId: id, revokedAt: new Date().toISOString() };
    },
  };
}
