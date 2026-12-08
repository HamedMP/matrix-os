import { sql, type Kysely } from "kysely";
import { RabbitActionOverridesSchema, resolveActionRule, type RabbitActionOverrides, type RabbitActionRule, type RabbitAutonomy } from "@matrix-os/contracts/rabbits";

export interface RabbitActionInput { ownerId: string; botId: string; action: string; amountMicroUsd?: number }

export interface RabbitActionDecision {
  rule: RabbitActionRule;
  /**
   * Whether the bot has a live rabbit profile. Without one the rule is only the ask_all fallback, not something the
   * owner chose, so a caller that refuses on `ask` must not refuse a bot that is not a rabbit.
   */
  profiled: boolean;
}

/**
 * FR-16 effect boundary: the bot runtime asks this before an effect runs.
 * `ask` means create a bot_approvals interaction and wait; `deny` refuses.
 * A rabbit without a profile row (not yet reconciled) falls back to the
 * strictest sensible default (ask_all), never to allow.
 */
export interface RabbitActionPolicy {
  /** The effective rule, and whether a rabbit profile set it. */
  decide(input: RabbitActionInput): Promise<RabbitActionDecision>;
  /** The effective rule alone. */
  check(input: RabbitActionInput): Promise<RabbitActionRule>;
}

const RULE_RANK = { allow: 0, ask: 1, deny: 2 } as const;

/** `edit_path` glob: `**` any depth, `*` one segment, `{a,b}` alternatives. */
export function matchesPathGlob(glob: string, path: string): boolean {
  let pattern = "";
  // A comma is an alternative only inside one brace group; anywhere else it is a literal comma in the file name.
  let inBraces = false;
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]!;
    if (char === "*" && glob[index + 1] === "*") {
      pattern += glob[index + 2] === "/" ? "(?:.*/)?" : ".*";
      index += glob[index + 2] === "/" ? 2 : 1;
    } else if (char === "*") pattern += "[^/]*";
    else if (char === "{" && !inBraces) { pattern += "(?:"; inBraces = true; }
    else if (char === "}" && inBraces) { pattern += ")"; inBraces = false; }
    else if (char === "," && inBraces) pattern += "|";
    else pattern += char.replace(/[.+^$(){}|[\]\\]/g, "\\$&");
  }
  // An unclosed group never matches anything (the contract refuses such globs on save).
  if (inBraces) return false;
  return new RegExp(`^${pattern}$`).test(path);
}

/** For a concrete `edit_path:<path>`, the most restrictive override whose glob matches it. */
function pathOverride(overrides: RabbitActionOverrides, action: string): RabbitActionOverrides {
  if (!action.startsWith("edit_path:")) return overrides;
  const path = action.slice("edit_path:".length);
  let best: RabbitActionOverrides[string] | undefined;
  for (const [key, override] of Object.entries(overrides)) {
    if (!key.startsWith("edit_path:") || !matchesPathGlob(key.slice("edit_path:".length), path)) continue;
    if (!best || RULE_RANK[override.rule] > RULE_RANK[best.rule]) best = override;
  }
  return best ? { ...overrides, [action]: best } : overrides;
}

export function createRabbitActionPolicy<Database>(db: Kysely<Database>, options: {
  /** Owner approval rules (34.13); added with the approval-rules table. */
  ownerRules?: (ownerId: string) => Promise<Partial<Record<string, "ask" | "deny">>>;
  /** Org policy denies (WS-11). */
  orgDenies?: (ownerId: string) => Promise<readonly string[]>;
} = {}): RabbitActionPolicy {
  async function decide({ ownerId, botId, action, amountMicroUsd }: RabbitActionInput): Promise<RabbitActionDecision> {
    const result = await sql<{ autonomy: RabbitAutonomy; action_overrides: unknown }>`
      SELECT autonomy, action_overrides FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${botId} AND archived_at IS NULL`.execute(db);
    const row = result.rows[0];
    const overrides = RabbitActionOverridesSchema.safeParse(row?.action_overrides ?? {});
    // A legacy or damaged rule must never turn a stored Deny into the level's default Allow.
    if (!overrides.success) return { rule: "deny", profiled: true };
    const rule = resolveActionRule({
      level: row?.autonomy ?? "ask_all",
      action,
      ...(amountMicroUsd !== undefined ? { amountMicroUsd } : {}),
      overrides: pathOverride(overrides.data, action),
      ownerRules: (await options.ownerRules?.(ownerId)) ?? {},
      orgDenies: (await options.orgDenies?.(ownerId)) ?? [],
    });
    return { rule, profiled: row !== undefined };
  }
  return { decide, check: async (input) => (await decide(input)).rule };
}

/** Whether a live rabbit is paused at this moment (FR-35). */
export function createRabbitPauseReader<Database>(db: Kysely<Database>, now: () => Date = () => new Date()) {
  return async (ownerId: string, botId: string): Promise<boolean> => {
    const result = await sql<{ paused: number }>`SELECT 1 AS paused FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${botId}
      AND archived_at IS NULL AND paused_until IS NOT NULL AND paused_until > ${now().toISOString()}`.execute(db);
    return result.rows.length > 0;
  };
}

type PauseExecutor = import("kysely").QueryExecutorProvider;
type PauseColumn = import("kysely").Expression<string>;

/**
 * The same pause for a caller that must decide it together with its own write (the routine scheduler, FR-35): as a
 * condition inside its query, and as a locked read inside its transaction. A read apart from the write leaves a gap
 * in which the owner's pause commits and the write still goes through.
 *
 * Never paused while rabbits are off, and never before the rabbit ledger exists (rabbits never migrated on this
 * owner database). Any other read failure reaches the caller, whose statement or transaction then changes nothing.
 */
export function createRabbitPauseHold(options: { enabled(): Promise<boolean> }) {
  /** `to_regclass` answers a missing table as NULL instead of an error, which would abort the caller's transaction. */
  async function ledger(executor: PauseExecutor): Promise<boolean> {
    if (!(await options.enabled())) return false;
    const result = await sql<{ present: boolean }>`SELECT to_regclass('rabbit_profiles') IS NOT NULL AS present`.execute(executor);
    return result.rows[0]?.present === true;
  }
  return {
    /**
     * SQL for "the bot in these columns is a rabbit paused at `now`", or null when no rabbit can be paused. Put in the
     * WHERE of a paged scan, before its LIMIT, so held rows never fill the page.
     */
    async condition(executor: PauseExecutor, bot: { ownerId: PauseColumn; botId: PauseColumn; now: string }) {
      if (!(await ledger(executor))) return null;
      return sql<boolean>`EXISTS (SELECT 1 FROM rabbit_profiles paused_rabbit
        WHERE paused_rabbit.owner_id = ${bot.ownerId} AND paused_rabbit.rabbit_id = ${bot.botId}
        AND paused_rabbit.archived_at IS NULL AND paused_rabbit.paused_until > ${bot.now})`;
    },
    /**
     * Reads the pause inside the caller's transaction and holds the profile row share-locked until it ends. A pause
     * is an UPDATE of that row, so the two are serialized: a pause that committed first is read here, and one that
     * comes after waits for the caller's commit. A bot with no rabbit profile is not paused.
     */
    async locked(transaction: PauseExecutor, bot: { ownerId: string; botId: string; now: string }): Promise<boolean> {
      if (!(await ledger(transaction))) return false;
      const result = await sql<{ paused: boolean }>`
        SELECT (paused_until IS NOT NULL AND paused_until > ${bot.now}) AS paused FROM rabbit_profiles
        WHERE owner_id = ${bot.ownerId} AND rabbit_id = ${bot.botId} AND archived_at IS NULL FOR SHARE`.execute(transaction);
      return result.rows[0]?.paused === true;
    },
  };
}
