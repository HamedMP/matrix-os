import fc from "fast-check";
import { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import { createActionTokenStore } from "../../../packages/gateway/src/mobile/action-tokens.js";
import { bootstrapMobileDatabase, type MobileDatabase } from "../../../packages/gateway/src/mobile/schema.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

/** The claim/consume rules of specs/2794-mobile/models/MobileActionTokens.tla, as a tiny reference model. */
interface Model { claimed: "approve" | "deny" | null; consumed: boolean; expired: boolean }

type Command = { op: "claim"; decision: "approve" | "deny" } | { op: "consume" } | { op: "expire" };

describe("action token store follows the TLA+ model (model-based property)", () => {
  let db: Kysely<MobileDatabase>;
  beforeAll(async () => {
    const pglite = await createTestPGlite();
    db = new Kysely<MobileDatabase>({ dialect: pglite.dialect });
    await bootstrapNotificationDatabase(db as unknown as Kysely<NotificationDatabase>);
    await bootstrapMobileDatabase(db);
  });
  afterAll(async () => { await db.destroy(); });

  it("agrees with the model on every command sequence", async () => {
    const command = fc.oneof(
      fc.constantFrom("approve" as const, "deny" as const).map((decision): Command => ({ op: "claim", decision })),
      fc.constant<Command>({ op: "consume" }),
      fc.constant<Command>({ op: "expire" }),
    );
    await fc.assert(fc.asyncProperty(fc.array(command, { maxLength: 12 }), async (commands) => {
      let clock = 1_000_000;
      const store = createActionTokenStore({ db, now: () => clock });
      const { tokenHash } = await store.mint({ ownerId: "u", deviceTokenHash: "e".repeat(64), approval: { approvalId: "a", revision: 1, actionDigest: "d".repeat(64), sessionGeneration: "1" }, allowed: ["approve", "deny"], expiresAt: clock + 1_000 });
      const model: Model = { claimed: null, consumed: false, expired: false };
      for (const c of commands) {
        if (c.op === "expire") {
          clock += 2_000;
          model.expired = true;
        } else if (c.op === "consume") {
          const consumed = await store.consume(tokenHash);
          expect(consumed).toBe(!model.consumed);
          model.consumed = true;
        } else {
          const result = await store.claim(tokenHash, c.decision);
          const canClaim = !model.consumed && !model.expired && (model.claimed === null || model.claimed === c.decision);
          if (canClaim) {
            expect(result.kind).toBe("claimed");
            model.claimed = c.decision;
          } else if (model.claimed !== null) {
            expect(result).toEqual({ kind: "already_decided", decision: model.claimed });
          } else {
            expect(result.kind).toBe("expired");
          }
        }
      }
      await db.deleteFrom("mobile_action_tokens").execute();
    }), { numRuns: 60 });
  });
});
