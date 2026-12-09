import { sql, type Kysely } from "kysely";
import { RabbitActionOverridesSchema, isStandingGrantClass, resolveActionRule, type RabbitActionOverrides, type RabbitActionRule, type RabbitAutonomy } from "@matrix-os/contracts/rabbits";

export interface RabbitActionInput { ownerId: string; botId: string; action: string; amountMicroUsd?: number }

export interface RabbitActionDecision {
  rule: RabbitActionRule;
  /**
   * Whether the bot has a live rabbit profile. Without one the rule is only the ask_all fallback, not something the
   * owner chose, so a caller that refuses on `ask` must not refuse a bot that is not a rabbit.
   */
  profiled: boolean;
}

export interface RabbitEffectInput { ownerId: string; botId: string; actions: readonly string[] }

/** What the final effect guard decides from: one committed state of the rabbit's profile. */
export interface RabbitEffectSnapshot {
  /** FR-35: the rabbit is paused at the moment of the read. */
  paused: boolean;
  /** See RabbitActionDecision.profiled. */
  profiled: boolean;
  /** The effective rule of each action, in the order given. */
  rules: RabbitActionRule[];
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
  /** Pause and the effective rule of every given action, all from one read of the rabbit's profile row. */
  snapshot(input: RabbitEffectInput): Promise<RabbitEffectSnapshot>;
  /** The effective rule alone. */
  check(input: RabbitActionInput): Promise<RabbitActionRule>;
  /**
   * R.10 "Grant and continue" at runtime: whether the owner's standing Allow for this rabbit answers a call of these
   * classes, so it is not asked about. True only when every class is one a standing rule may answer
   * (`isStandingGrantClass`), carries an Allow the owner saved on this rabbit (never just its level's default), and
   * no owner or organization rule overrides it. No classes, no profile or unreadable rules: false.
   */
  standing(input: RabbitEffectInput): Promise<boolean>;
  /**
   * Whether "Grant and continue" may be offered for a call of these classes: null when saving an Allow for each would
   * make `standing` true, otherwise why not. Read with the same rules `standing` reads.
   */
  grantable(input: RabbitEffectInput): Promise<null | "unclassified" | "risky" | "rules">;
}

const RULE_RANK = { allow: 0, ask: 1, deny: 2 } as const;

/**
 * One step of a compiled glob. `char` takes exactly that character, `segment` any character but `/`, `any` every
 * character (a path may hold line separators and anything else the artifact writer accepts), and `split` takes
 * nothing and continues at each of its targets.
 */
type GlobStep =
  | { kind: "char"; char: string; next: number }
  | { kind: "segment" | "any"; next: number }
  | { kind: "split"; next: number[] }
  | { kind: "end" };
type GlobPart = { kind: "char"; char: string } | { kind: "star" } | { kind: "globstar" } | { kind: "globstarSlash" } | { kind: "group"; options: GlobPart[][] };

/** Reads a glob into its parts, or null for an unclosed group (the contract refuses such globs on save). */
function parsePathGlob(glob: string): GlobPart[] | null {
  const parts: GlobPart[] = [];
  // A comma is an alternative only inside one brace group; anywhere else it is a literal comma in the file name.
  let group: GlobPart[][] | undefined;
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]!;
    const into = group ? group[group.length - 1]! : parts;
    if (char === "*" && glob[index + 1] === "*") {
      const slash = glob[index + 2] === "/";
      into.push({ kind: slash ? "globstarSlash" : "globstar" });
      index += slash ? 2 : 1;
    } else if (char === "*") into.push({ kind: "star" });
    else if (char === "{" && !group) group = [[]];
    else if (char === "}" && group) { parts.push({ kind: "group", options: group }); group = undefined; }
    else if (char === "," && group) group.push([]);
    else into.push({ kind: "char", char });
  }
  return group ? null : parts;
}

/** Appends the steps for `parts` so that they continue at step `next`; returns the step they start at. */
function compilePathGlob(steps: GlobStep[], parts: readonly GlobPart[], next: number): number {
  const add = (step: GlobStep) => steps.push(step) - 1;
  /** Zero or more of one consuming step, then `after`. */
  const repeat = (kind: "segment" | "any", after: number) => {
    const loop = add({ kind: "split", next: [after] });
    (steps[loop] as { next: number[] }).next.push(add({ kind, next: loop }));
    return loop;
  };
  let start = next;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]!;
    if (part.kind === "char") start = add({ kind: "char", char: part.char, next: start });
    else if (part.kind === "star") start = repeat("segment", start);
    else if (part.kind === "globstar") start = repeat("any", start);
    // `**/` is any number of whole leading directories, including none.
    else if (part.kind === "globstarSlash") start = add({ kind: "split", next: [start, repeat("any", add({ kind: "char", char: "/", next: start }))] });
    else {
      const after = start;
      start = add({ kind: "split", next: part.options.map(option => compilePathGlob(steps, option, after)) });
    }
  }
  return start;
}

/**
 * `edit_path` glob: `**` any depth, `*` one segment, `{a,b}` alternatives; every other character is itself.
 *
 * Matched by walking the path once while tracking every step the glob could be at, so the work is bounded by
 * glob length times path length whatever the pattern: no rule can make the gate backtrack. No regular expression
 * is involved, so nothing in a path (a line separator, `?`, `$`) is read as anything but a character.
 */
export function matchesPathGlob(glob: string, path: string): boolean {
  const parts = parsePathGlob(glob);
  if (!parts) return false;
  const steps: GlobStep[] = [{ kind: "end" }];
  const start = compilePathGlob(steps, parts, 0);
  /** Adds a step to the set, following splits through to the steps that take a character (or the end). */
  const reach = (set: Set<number>, from: number) => {
    const pending = [from];
    while (pending.length > 0) {
      const index = pending.pop()!;
      if (set.has(index)) continue;
      set.add(index);
      const step = steps[index]!;
      if (step.kind === "split") pending.push(...step.next);
    }
  };
  let current = new Set<number>();
  reach(current, start);
  for (let index = 0; index < path.length && current.size > 0; index += 1) {
    const char = path[index]!;
    const following = new Set<number>();
    for (const at of current) {
      const step = steps[at]!;
      if (step.kind === "any" || (step.kind === "segment" && char !== "/") || (step.kind === "char" && step.char === char)) reach(following, step.next);
    }
    current = following;
  }
  return current.has(0);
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
  /** The moment a pause is measured against. */
  now?: () => Date;
} = {}): RabbitActionPolicy {
  const now = options.now ?? (() => new Date());
  /**
   * The rabbit's live profile row, read in one statement: its rules and whether it is paused are the same committed
   * state. The owner's and the org's rules are read first, so this read is the last thing awaited before an answer.
   */
  async function read(ownerId: string, botId: string) {
    const ownerRules = (await options.ownerRules?.(ownerId)) ?? {};
    const orgDenies = (await options.orgDenies?.(ownerId)) ?? [];
    const result = await sql<{ autonomy: RabbitAutonomy; action_overrides: unknown; paused: boolean }>`
      SELECT autonomy, action_overrides, (paused_until IS NOT NULL AND paused_until > ${now().toISOString()}) AS paused
      FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${botId} AND archived_at IS NULL`.execute(db);
    const row = result.rows[0];
    const overrides = RabbitActionOverridesSchema.safeParse(row?.action_overrides ?? {});
    const rule = (action: string, amountMicroUsd?: number): RabbitActionRule => {
      // A legacy or damaged rule must never turn a stored Deny into the level's default Allow.
      if (!overrides.success) return "deny";
      return resolveActionRule({
        level: row?.autonomy ?? "ask_all",
        action,
        ...(amountMicroUsd !== undefined ? { amountMicroUsd } : {}),
        overrides: pathOverride(overrides.data, action),
        ownerRules,
        orgDenies,
      });
    };
    /** The rule the action would have with a saved Allow of its own: what is left is the owner's and the org's rules. */
    const allowable = (action: string): boolean => overrides.success && row !== undefined && overrides.data[action]?.rule !== "deny"
      && resolveActionRule({ level: row.autonomy, action, overrides: { ...overrides.data, [action]: { rule: "allow" } }, ownerRules, orgDenies }) === "allow";
    const allowed = (action: string): boolean => overrides.success && overrides.data[action]?.rule === "allow"
      && overrides.data[action]?.thresholdMicroUsd === undefined && allowable(action);
    return { rule, allowable, allowed, paused: row?.paused === true, profiled: row !== undefined };
  }
  async function standing({ ownerId, botId, actions }: RabbitEffectInput): Promise<boolean> {
    if (actions.length === 0 || !actions.every(isStandingGrantClass)) return false;
    const profile = await read(ownerId, botId);
    return actions.every(profile.allowed);
  }
  async function grantable({ ownerId, botId, actions }: RabbitEffectInput): Promise<null | "unclassified" | "risky" | "rules"> {
    if (actions.length === 0) return "unclassified";
    if (!actions.every(isStandingGrantClass)) return "risky";
    const profile = await read(ownerId, botId);
    return actions.every(profile.allowable) ? null : "rules";
  }
  async function decide({ ownerId, botId, action, amountMicroUsd }: RabbitActionInput): Promise<RabbitActionDecision> {
    const profile = await read(ownerId, botId);
    return { rule: profile.rule(action, amountMicroUsd), profiled: profile.profiled };
  }
  async function snapshot({ ownerId, botId, actions }: RabbitEffectInput): Promise<RabbitEffectSnapshot> {
    const profile = await read(ownerId, botId);
    return { paused: profile.paused, profiled: profile.profiled, rules: actions.map(action => profile.rule(action)) };
  }
  return { decide, snapshot, standing, grantable, check: async (input) => (await decide(input)).rule };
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
 * SQL for "`now` is outside these working hours" (Hatch "Works"), for a `work_hours` column of a rabbit_profiles row:
 * the weekday and wall-clock time are taken in the hours' own zone, so a daylight-saving change moves with it. No
 * hours (NULL) is never outside. Times are zero-padded "HH:MM" text, so they compare as text, and an end of "24:00"
 * covers the last minute of the day. The zone was accepted by this database before it was stored.
 */
function outsideWorkHours(hours: import("kysely").Expression<unknown>, now: string) {
  const local = sql`(${now}::timestamptz AT TIME ZONE (${hours} ->> 'tz'))`;
  return sql<boolean>`(${hours} IS NOT NULL AND NOT (
    (${hours} -> 'days') @> to_jsonb(EXTRACT(DOW FROM ${local})::int)
    AND to_char(${local}, 'HH24:MI') >= (${hours} ->> 'start')
    AND to_char(${local}, 'HH24:MI') < (${hours} ->> 'end')))`;
}

function isUndefinedColumn(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "42703";
}

/**
 * Whether a rabbit's ROUTINES are held at this moment: it is paused (FR-35), or the moment is outside its working
 * hours. Only the routine scheduler reads this. Chats and tasks the owner starts read `createRabbitPauseReader`, so
 * working hours never stop them. On a rabbit ledger from before working hours existed, only the pause is read.
 */
export function createRabbitRoutineHoldReader<Database>(db: Kysely<Database>, now: () => Date = () => new Date()) {
  const paused = createRabbitPauseReader(db, now);
  return async (ownerId: string, botId: string): Promise<boolean> => {
    const at = now().toISOString();
    try {
      const result = await sql<{ held: number }>`SELECT 1 AS held FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${botId}
        AND archived_at IS NULL AND ((paused_until IS NOT NULL AND paused_until > ${at}) OR ${outsideWorkHours(sql.ref("work_hours"), at)})`.execute(db);
      return result.rows.length > 0;
    } catch (error: unknown) {
      if (isUndefinedColumn(error)) return paused(ownerId, botId);
      throw error;
    }
  };
}

/**
 * The same hold for a caller that must decide it together with its own write (the routine scheduler): as a condition
 * inside its query, and as a locked read inside its transaction. A read apart from the write leaves a gap in which
 * the owner's pause (FR-35) or a change of working hours commits and the write still goes through.
 *
 * Nothing is held while rabbits are off, and nothing before the rabbit ledger exists (rabbits never migrated on this
 * owner database); a ledger from before working hours existed holds on the pause alone. Any other read failure
 * reaches the caller, whose statement or transaction then changes nothing.
 */
export function createRabbitPauseHold(options: { enabled(): Promise<boolean> }) {
  /**
   * What the ledger can answer. The catalog is asked instead of the table: a missing table or column there is a
   * plain answer, where in a query it would be an error that aborts the caller's transaction.
   */
  async function ledger(executor: PauseExecutor): Promise<{ hours: boolean } | null> {
    if (!(await options.enabled())) return null;
    const result = await sql<{ present: boolean; hours: boolean }>`SELECT to_regclass('rabbit_profiles') IS NOT NULL AS present,
      EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('rabbit_profiles') AND attname = 'work_hours' AND NOT attisdropped) AS hours`.execute(executor);
    return result.rows[0]?.present === true ? { hours: result.rows[0].hours === true } : null;
  }
  return {
    /**
     * SQL for "the bot in these columns is a rabbit whose routines are held at `now`" (paused, or outside its working
     * hours), or null when no rabbit can be held. Put in the WHERE of a paged scan, before its LIMIT, so held rows
     * never fill the page.
     */
    async condition(executor: PauseExecutor, bot: { ownerId: PauseColumn; botId: PauseColumn; now: string }) {
      const known = await ledger(executor);
      if (!known) return null;
      return sql<boolean>`EXISTS (SELECT 1 FROM rabbit_profiles held_rabbit
        WHERE held_rabbit.owner_id = ${bot.ownerId} AND held_rabbit.rabbit_id = ${bot.botId}
        AND held_rabbit.archived_at IS NULL AND (held_rabbit.paused_until > ${bot.now}
          ${known.hours ? sql`OR ${outsideWorkHours(sql.ref("held_rabbit.work_hours"), bot.now)}` : sql``}))`;
    },
    /**
     * Reads the hold inside the caller's transaction and keeps the profile row share-locked until it ends. A pause
     * and a change of working hours are UPDATEs of that row, so they are serialized with the caller: one that
     * committed first is read here, and one that comes after waits for the caller's commit. A bot with no rabbit
     * profile is not held.
     */
    async locked(transaction: PauseExecutor, bot: { ownerId: string; botId: string; now: string }): Promise<boolean> {
      const known = await ledger(transaction);
      if (!known) return false;
      const result = await sql<{ held: boolean }>`
        SELECT ((paused_until IS NOT NULL AND paused_until > ${bot.now})
          ${known.hours ? sql`OR ${outsideWorkHours(sql.ref("work_hours"), bot.now)}` : sql``}) AS held FROM rabbit_profiles
        WHERE owner_id = ${bot.ownerId} AND rabbit_id = ${bot.botId} AND archived_at IS NULL FOR SHARE`.execute(transaction);
      return result.rows[0]?.held === true;
    },
  };
}
