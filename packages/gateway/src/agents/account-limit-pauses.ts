import { isDeepStrictEqual } from "node:util";
import type { Kysely } from "kysely";
import { z } from "zod/v4";
import { AccountSwitchEventSchema, HarnessLimitSignalSchema, type AccountSwitchEvent, type HarnessLimitSignal } from "@matrix-os/contracts/ai-accounts";
import type { AgentsDatabase } from "./database.js";
import { AccountPauseEvidenceSchema, isLiveAccountOrigin, type AccountPauseEvidence, type PausedAccountOrigin } from "./account-resume.js";

/** Private managed-harness turn boundary. No HTTP, agent tool, ordinary PTY or screen-text input. */
export interface AccountLimitPauses {
  recordAtBoundary(signal: HarnessLimitSignal, origin: AccountPauseEvidence): Promise<string | null>;
  getByDecisionId(ownerId: string, decisionId: string): Promise<{ signal: HarnessLimitSignal; origin: PausedAccountOrigin } | null>;
}

export function createAccountLimitPauses(db: Kysely<AgentsDatabase>, ownerId: string,
  onLimitSignal?: (signal: HarnessLimitSignal) => Promise<AccountSwitchEvent>): AccountLimitPauses {
  return {
    async recordAtBoundary(sourceSignal, observation) {
      const parsedSignal = HarnessLimitSignalSchema.safeParse(sourceSignal);
      const parsedOrigin = AccountPauseEvidenceSchema.safeParse(observation);
      if (!onLimitSignal || !parsedSignal.success || !parsedOrigin.success) return null;
      const signal = parsedSignal.data;
      const origin = parsedOrigin.data;
      const read = () => db.selectFrom("agent_account_limit_pauses").selectAll().where("owner_id", "=", ownerId)
        .where("limit_event_id", "=", signal.limitEventId).executeTakeFirst();
      let row = await read();
      // Reserve the complete physical observation before asking the independently idempotent
      // lifecycle service for a decision. A restart can replay both halves with the same source ID.
      if (!row) {
        if (!await isLiveAccountOrigin(db, ownerId, origin, signal)) return null;
        const inserted = await db.insertInto("agent_account_limit_pauses").values({ owner_id: ownerId, limit_event_id: signal.limitEventId,
          signal: JSON.stringify(signal), origin: JSON.stringify(origin), decision_id: null })
          .onConflict(conflict => conflict.columns(["owner_id", "limit_event_id"]).doNothing()).returningAll().executeTakeFirst();
        row = inserted ?? await read();
      }
      if (!row || !isDeepStrictEqual(row.signal, signal) || !isDeepStrictEqual(row.origin, origin)) return null;
      if (row.decision_id) return row.decision_id;
      const returned = AccountSwitchEventSchema.safeParse(await onLimitSignal(signal));
      if (!returned.success) return null;
      const decision = returned.data;
      if (decision.limitEventId !== signal.limitEventId || decision.sessionRef !== signal.sessionRef || decision.harness !== signal.harness
        || decision.fromMemberId !== signal.memberId || decision.model !== signal.model) return null;
      const bound = await db.updateTable("agent_account_limit_pauses").set({ decision_id: decision.id }).where("owner_id", "=", ownerId)
        .where("limit_event_id", "=", signal.limitEventId).where(eb => eb.or([eb("decision_id", "is", null), eb("decision_id", "=", decision.id)]))
        .returning("decision_id").executeTakeFirst();
      return bound?.decision_id ?? null;
    },
    async getByDecisionId(requestOwnerId, decisionId) {
      if (requestOwnerId !== ownerId || !z.uuid().safeParse(decisionId).success) return null;
      const row = await db.selectFrom("agent_account_limit_pauses").select(["origin", "signal"]).where("owner_id", "=", ownerId)
        .where("decision_id", "=", decisionId).executeTakeFirst();
      return row ? { signal: HarnessLimitSignalSchema.parse(row.signal), origin: { ...AccountPauseEvidenceSchema.parse(row.origin), eventId: decisionId } } : null;
    },
  };
}
