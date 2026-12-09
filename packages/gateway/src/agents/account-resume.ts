import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import { HarnessLimitSignalSchema, type AccountResumeRequest } from "@matrix-os/contracts/ai-accounts";
import type { AgentsDatabase } from "./database.js";

const OfferSchema = HarnessLimitSignalSchema.pick({ sessionRef: true, harness: true, model: true })
  .extend({ eventId: z.uuid(), memberId: z.uuid() }).strict();

const Ref = z.string().min(1).max(512);
const OriginSchema = z.strictObject({
  ownerId: Ref, eventId: z.uuid(), sessionRef: Ref, nodeId: Ref, computerId: Ref, workspaceId: Ref, tabId: Ref,
  incarnation: Ref, physicalPaneId: Ref, runId: Ref, contextRef: Ref, worktreeRef: Ref,
});
export type PausedAccountOrigin = z.infer<typeof OriginSchema>;
export const AccountPauseEvidenceSchema = OriginSchema.omit({ eventId: true });
export type AccountPauseEvidence = z.infer<typeof AccountPauseEvidenceSchema>;
const ReceiptSchema = z.strictObject({ origin: OriginSchema, offer: OfferSchema, runId: Ref, workspaceId: Ref, tabId: Ref, incarnation: Ref });
export type AccountRunReceipt = z.infer<typeof ReceiptSchema>;

/** WS-1 resolves the actual paused turn and launches in its worktree and conversation. startFresh
 * rechecks the physical pause at dispatch, preserves the original and deduplicates by owner/event
 * across restarts. findStarted returns the applied account/model and distinct run identity. */
export interface PausedAccountRuntime {
  resolvePaused(ownerId: string, offer: AccountResumeRequest): Promise<PausedAccountOrigin | null>;
  startFresh(origin: PausedAccountOrigin, offer: AccountResumeRequest): Promise<AccountRunReceipt | null>;
  findStarted(ownerId: string, eventId: string): Promise<AccountRunReceipt | null>;
}
export interface AccountResumeOffers {
  getResumeOffer(eventId: string): Promise<AccountResumeRequest | null>;
}

const RETRY_AFTER_MS = 60_000;
const JOIN_TIMEOUT_MS = 5_000;

/** Match the observed physical incarnation to the owner's current registered terminal. */
export async function isLiveAccountOrigin(db: Kysely<AgentsDatabase>, ownerId: string, origin: AccountPauseEvidence,
  request: Pick<AccountResumeRequest, "sessionRef" | "harness">): Promise<boolean> {
  if (origin.ownerId !== ownerId || origin.sessionRef !== request.sessionRef
    || (request.sessionRef.startsWith("terminal:") && request.sessionRef !== `terminal:${origin.workspaceId}:${origin.tabId}`)) return false;
  const node = await db.selectFrom("agent_nodes").select("id").where("owner_id", "=", ownerId).where("id", "=", origin.nodeId)
    .where("computer_id", "=", origin.computerId).where("workspace_id", "=", origin.workspaceId).where("tab_id", "=", origin.tabId)
    .where("incarnation", "=", origin.incarnation).where("harness", "=", request.harness === "antigravity" ? "agy" : request.harness)
    .where("state", "=", "live").where("deleted_at", "is", null).where("archived_at", "is", null).executeTakeFirst();
  return !!node;
}

export function createAccountResume({ db, ownerId, runtime, getResumeOffer, readBoundOrigin }: {
  db: Kysely<AgentsDatabase>; ownerId: string; runtime: PausedAccountRuntime;
  getResumeOffer: AccountResumeOffers["getResumeOffer"];
  readBoundOrigin(ownerId: string, decisionId: string): Promise<PausedAccountOrigin | null>;
}): (offer: AccountResumeRequest) => Promise<boolean> {
  return async input => {
    try {
      const request = OfferSchema.safeParse(input);
      if (!request.success) return false;
      const offer = request.data;
      const read = () => db.selectFrom("agent_account_resumes").selectAll()
        .where("owner_id", "=", ownerId).where("event_id", "=", offer.eventId).executeTakeFirst();
      const row = await read();
      if (row && !isDeepStrictEqual(row.offer, offer)) return false;
      if (row?.receipt) return true;

      const save = async (result: AccountRunReceipt | null, origin: PausedAccountOrigin) => {
        const parsed = ReceiptSchema.safeParse(result);
        if (!parsed.success) return false;
        const receipt = parsed.data;
        if (!isDeepStrictEqual(receipt.offer, offer) || !isDeepStrictEqual(receipt.origin, origin)
          || receipt.workspaceId !== origin.workspaceId || receipt.tabId === origin.tabId || receipt.runId === origin.runId) return false;
        const saved = await db.updateTable("agent_account_resumes").set({ receipt: JSON.stringify(receipt) })
          .where("owner_id", "=", ownerId).where("event_id", "=", offer.eventId).where(sql<boolean>`receipt IS NULL`).returning("event_id").executeTakeFirst();
        return !!saved || isDeepStrictEqual((await read())?.receipt, receipt);
      };
      if (row) {
        const applied = await runtime.findStarted(ownerId, offer.eventId);
        if (applied) return await save(applied, OriginSchema.parse(row.origin));
      }
      if (!isDeepStrictEqual(await getResumeOffer(offer.eventId), offer)) return false;
      const paused = OriginSchema.safeParse(await runtime.resolvePaused(ownerId, offer));
      if (!paused.success) return false;
      const origin = paused.data;
      if (origin.eventId !== offer.eventId || (row && !isDeepStrictEqual(row.origin, origin))
        || !isDeepStrictEqual(await readBoundOrigin(ownerId, offer.eventId), origin)
        || !await isLiveAccountOrigin(db, ownerId, origin, offer)) return false;

      // Only a claimant dispatches. Recovery first looks for the physical launch receipt. A lost
      // claimant can retry the identical launch after the lease because the terminal also deduplicates.
      const claim = row
        ? await db.updateTable("agent_account_resumes").set({ attempted_at: sql`now()` })
          .where("owner_id", "=", ownerId).where("event_id", "=", offer.eventId).where(sql<boolean>`receipt IS NULL`)
          .where(sql<boolean>`attempted_at < now() - ${RETRY_AFTER_MS} * interval '1 millisecond'`).returning("event_id").executeTakeFirst()
        : await db.insertInto("agent_account_resumes").values({ owner_id: ownerId, event_id: offer.eventId, origin: JSON.stringify(origin),
          offer: JSON.stringify(offer), attempted_at: sql`now()` }).onConflict(conflict => conflict.columns(["owner_id", "event_id"]).doNothing())
          .returning("event_id").executeTakeFirst();
      if (!claim) {
        const deadline = Date.now() + JOIN_TIMEOUT_MS;
        for (let pause = 50; ; pause = Math.min(500, pause * 2)) {
          const winner = await read();
          if (!winner || !isDeepStrictEqual(winner.offer, offer) || !isDeepStrictEqual(winner.origin, origin)) return false;
          if (winner.receipt) return true;
          const applied = await runtime.findStarted(ownerId, offer.eventId);
          if (applied) return await save(applied, origin);
          const remaining = deadline - Date.now();
          if (remaining <= 0) return false;
          await delay(Math.min(pause, remaining));
        }
      }
      if (!isDeepStrictEqual(await getResumeOffer(offer.eventId), offer)) return false;
      try {
        return await save(await runtime.startFresh(origin, offer), origin);
      } catch (error: unknown) {
        // The terminal may have committed the fresh launch before its reply was lost.
        console.warn("[agents] reconciling fresh run:", error instanceof Error ? error.name : "unknown_error");
        return await save(await runtime.findStarted(ownerId, offer.eventId), origin);
      }
    } catch (error: unknown) {
      console.warn("[agents] account resume unavailable:", error instanceof Error ? error.name : "unknown_error");
      return false;
    }
  };
}
