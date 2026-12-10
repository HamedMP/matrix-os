import { createHash } from "node:crypto";
import { sql, type QueryExecutorProvider } from "kysely";
import type { ChatOwner } from "../chat/records.js";

export function slackReviewPolicyIdentity(policy: string | null | undefined): string | undefined {
  return policy === undefined ? undefined : createHash("sha256").update(JSON.stringify(policy)).digest("hex");
}

/** Called under the owner's Agent settings lock. Only the policy fingerprint enters the watch record. */
export async function fenceSlackPilotReviewPolicyChange(
  tx: QueryExecutorProvider, owner: ChatOwner, agentId: string, policy: string | null, at: string,
) {
  if (owner.type !== "personal") return;
  const { rows: [table] } = await sql<{ registered: boolean }>`
    SELECT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('slack_pilot_review_rules')
      AND attname='contextual_enabled' AND NOT attisdropped) AS registered
  `.execute(tx);
  if (!table?.registered) return;
  const identity = slackReviewPolicyIdentity(policy)!;
  await sql`UPDATE slack_pilot_review_rules SET revision=revision+1, contextual_enabled=enabled OR contextual_enabled, enabled=FALSE,
    document=document || jsonb_build_object('revision', revision+1,
      'policyIdentity', ${identity}::text, 'enabledAfter', ${at}::text)
    WHERE owner_id=${owner.ownerId} AND agent_id=${agentId}
    AND document->>'policyIdentity' IS DISTINCT FROM ${identity}`.execute(tx);
}
