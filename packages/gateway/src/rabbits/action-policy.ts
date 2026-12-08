import { sql, type Kysely } from "kysely";
import { RabbitActionOverridesSchema, resolveActionRule, type RabbitActionRule, type RabbitAutonomy } from "@matrix-os/contracts/rabbits";

/**
 * FR-16 effect boundary: the bot runtime asks this before an effect runs.
 * `ask` means create a bot_approvals interaction and wait; `deny` refuses.
 * A rabbit without a profile row (not yet reconciled) falls back to the
 * strictest sensible default (ask_all), never to allow.
 */
export interface RabbitActionPolicy {
  check(input: { ownerId: string; botId: string; action: string; amountMicroUsd?: number }): Promise<RabbitActionRule>;
}

export function createRabbitActionPolicy(db: Kysely<unknown>, options: {
  /** Owner approval rules (34.13); added with the approval-rules table. */
  ownerRules?: (ownerId: string) => Promise<Partial<Record<string, "ask" | "deny">>>;
  /** Org policy denies (WS-11). */
  orgDenies?: (ownerId: string) => Promise<readonly string[]>;
} = {}): RabbitActionPolicy {
  return {
    async check({ ownerId, botId, action, amountMicroUsd }) {
      const result = await sql<{ autonomy: RabbitAutonomy; action_overrides: unknown }>`
        SELECT autonomy, action_overrides FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${botId} AND archived_at IS NULL`.execute(db);
      const row = result.rows[0];
      const overrides = RabbitActionOverridesSchema.safeParse(row?.action_overrides);
      return resolveActionRule({
        level: row?.autonomy ?? "ask_all",
        action,
        ...(amountMicroUsd !== undefined ? { amountMicroUsd } : {}),
        overrides: overrides.success ? overrides.data : {},
        ownerRules: (await options.ownerRules?.(ownerId)) ?? {},
        orgDenies: (await options.orgDenies?.(ownerId)) ?? [],
      });
    },
  };
}
