import fc from "fast-check";
import { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import { createActionTokenStore, createDeviceStore } from "../../../packages/gateway/src/mobile/action-tokens.js";
import { sha256Hex } from "../../../packages/gateway/src/mobile/device-proof.js";
import { bootstrapMobileDatabase, type MobileDatabase } from "../../../packages/gateway/src/mobile/schema.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

const DEVICE_PUSH = "ExponentPushToken[model]";
const SECRET = Buffer.alloc(32, 7);

/** The claim/consume rules of specs/2794-mobile/models/MobileActionTokens.tla, as a tiny reference model. */
type Decision = "approve" | "deny";
type Outcome = { result: "applied" } | { result: "already_decided"; decision?: Decision } | { result: "expired" };
interface Model { claimed: Decision | null; outcome: Outcome | null; expired: boolean; registered: boolean }

type Command = { op: "claim"; decision: Decision } | { op: "consume"; outcome: Outcome } | { op: "expire" } | { op: "replace" };

/** What a consumed token reports to a later request for `decision`. */
function settledFor(outcome: Outcome, claimed: Decision, decision: Decision): Outcome {
  if (outcome.result !== "applied") return outcome;
  return decision === claimed ? outcome : { result: "already_decided", decision: claimed };
}

describe("action token store follows the TLA+ model (model-based property)", () => {
  let db: Kysely<MobileDatabase>;
  beforeAll(async () => {
    const pglite = await createTestPGlite();
    db = new Kysely<MobileDatabase>({ dialect: pglite.dialect });
    await bootstrapNotificationDatabase(db as unknown as Kysely<NotificationDatabase>);
    await bootstrapMobileDatabase(db);
    await db.insertInto("notification_push_tokens").values({ token: DEVICE_PUSH, owner_id: "u", platform: "ios", created_at: new Date(1_000), last_seen_at: new Date(1_000) }).execute();
    await registerGrant();
  });
  afterAll(async () => { await db.destroy(); });

  async function registerGrant() {
    expect(await createDeviceStore({ db }).upsert({
      ownerId: "u", tokenHash: sha256Hex(DEVICE_PUSH), capabilities: ["actions_v1"], deviceSecret: SECRET, appBuild: "1",
    })).toBe("saved");
  }

  it("agrees with the model on every command sequence", async () => {
    const command = fc.oneof(
      fc.constantFrom("approve" as const, "deny" as const).map((decision): Command => ({ op: "claim", decision })),
      fc.constantFrom<Outcome>({ result: "applied" }, { result: "already_decided", decision: "approve" }, { result: "already_decided", decision: "deny" }, { result: "already_decided" }, { result: "expired" })
        .map((outcome): Command => ({ op: "consume", outcome })),
      fc.constant<Command>({ op: "expire" }),
      fc.constant<Command>({ op: "replace" }),
    );
    await fc.assert(fc.asyncProperty(fc.array(command, { maxLength: 12 }), async (commands) => {
      let clock = 1_000_000;
      const store = createActionTokenStore({ db, now: () => clock });
      const minted = await store.mint({ ownerId: "u", deviceTokenHash: sha256Hex(DEVICE_PUSH), approval: { approvalId: "a", revision: 1, actionDigest: "d".repeat(64), sessionGeneration: "1" }, allowed: ["approve", "deny"], expiresAt: clock + 1_000 });
      const { tokenHash } = minted!;
      const model: Model = { claimed: null, outcome: null, expired: false, registered: true };
      for (const c of commands) {
        if (c.op === "expire") {
          clock += 2_000;
          model.expired = true;
        } else if (c.op === "replace") {
          await db.updateTable("notification_push_tokens").set({ platform: "android" }).where("token", "=", DEVICE_PUSH).execute();
          await db.updateTable("notification_push_tokens").set({ platform: "ios" }).where("token", "=", DEVICE_PUSH).execute();
          await registerGrant();
          model.registered = false;
        } else if (c.op === "consume") {
          // The route consumes only after its own claim.
          if (model.claimed === null) continue;
          const consumed = await store.consume(tokenHash, c.outcome);
          expect(consumed).toBe(model.outcome === null);
          model.outcome ??= c.outcome;
        } else {
          const result = await store.claim(tokenHash, c.decision, SECRET);
          const canClaim = model.outcome === null && !model.expired && (model.claimed === null || model.claimed === c.decision);
          if (!model.registered) {
            expect(result).toEqual({ kind: "unregistered" });
          } else if (canClaim) {
            expect(result.kind).toBe("claimed");
            model.claimed = c.decision;
          } else if (model.outcome !== null && model.claimed !== null) {
            expect(result).toEqual({ kind: "settled", result: settledFor(model.outcome, model.claimed, c.decision) });
          } else if (model.claimed !== null && !model.expired) {
            expect(result).toEqual({ kind: "in_flight" });
          } else {
            expect(result.kind).toBe("expired");
          }
        }
      }
      await db.deleteFrom("mobile_action_tokens").execute();
    }), { numRuns: 60 });
  });
});
