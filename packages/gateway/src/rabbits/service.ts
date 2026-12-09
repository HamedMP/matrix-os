import {
  MATRIX_RABBIT_ID, MATRIX_RABBIT_LOOK, RabbitCursorSchema, lookFromSeed, RabbitLookSchema, deriveRabbitHandle, deriveRabbitStatus,
  anyNeedBlocking, deriveRabbitNeeds, isRabbitEmployee, normalizeRabbitWorkIdentity, RabbitComputerIdSchema,
  type RabbitListQuery, type RabbitListResponse, type RabbitSummary,
} from "@matrix-os/contracts/rabbits";
import type { ChatAgent } from "@matrix-os/contracts";
import { BotBlockedReasonSchema } from "@matrix-os/contracts/bots";
import type { Transaction } from "kysely";
import { botAvatarSeed } from "../bots/instantiation.js";
import { RabbitError } from "./errors.js";
import type { GalleryCursor, NewRabbitProfile, RabbitProfileRow, RabbitRepository, RabbitTaskSignals } from "./repository.js";

export interface RabbitAgentSource {
  list(owner: { type: "personal"; ownerId: string }, includeArchived?: boolean): Promise<ChatAgent[]>;
}

export interface RabbitServiceOptions {
  repository: RabbitRepository;
  agents: RabbitAgentSource;
  /** Owner advisory lock, taken before any rabbit row (spec lock order). */
  lockOwner(trx: Transaction<unknown>, ownerId: string): Promise<void>;
  /** Label of this Matrix computer, the default home and record computer. */
  computerLabel: string;
  /**
   * Called after each real reconcile pass (not a throttled one), outside its transaction. Starts follow-up work for
   * the owner, such as retrying pending instruction syncs; it must return at once and never throw.
   */
  afterReconcile?: (ownerId: string) => void;
  now?: () => Date;
}

const DEFAULT_CAREER = "Assistant";
export const MATRIX_RABBIT_NAME = "The rabbit";
const MATRIX_RABBIT_CAREER = "Your assistant";
const RECONCILE_INTERVAL_MS = 5_000;
const MAX_RECONCILED_OWNERS = 64;

function iso(value: string | Date): string {
  return new Date(value).toISOString();
}

function encodeCursor(row: RabbitProfileRow): string {
  return Buffer.from(JSON.stringify({ m: row.is_matrix_rabbit, c: iso(row.created_at), r: row.rabbit_id })).toString("base64url");
}

function decodeCursor(value: string): GalleryCursor {
  try {
    const parsed = JSON.parse(Buffer.from(RabbitCursorSchema.parse(value), "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof parsed.m !== "boolean" || typeof parsed.c !== "string" || !Number.isFinite(Date.parse(parsed.c))
      || typeof parsed.r !== "string" || !/^bot_[a-z0-9]{8,64}$/.test(parsed.r)) throw new RabbitError("invalid_request");
    return { matrix: parsed.m, createdAt: parsed.c, rabbitId: parsed.r };
  } catch (error: unknown) {
    if (error instanceof RabbitError) throw error;
    throw new RabbitError("invalid_request");
  }
}

/**
 * Projects existing Bots as rabbits. Reads reconcile profile rows with the
 * live agent files (backfill, FR-40 "The rabbit", archive) before paging.
 */
export class RabbitService {
  private readonly reconciledAt = new Map<string, number>();
  private readonly now: () => Date;

  constructor(private readonly options: RabbitServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** Live agents now (no profile writes); read under the owner lock when a decision depends on it. */
  async liveAgents(ownerId: string): Promise<Map<string, ChatAgent>> {
    const agents = await this.options.agents.list({ type: "personal", ownerId });
    return new Map(agents.filter((agent) => !agent.archived).map((agent) => [agent.id, agent]));
  }

  /** Initializes the gallery row under the owner lock held by Hatch activation. */
  async prepareHatchProfile(trx: Transaction<unknown>, ownerId: string, name: string,
    profile: Pick<NewRabbitProfile, "rabbitId" | "career" | "look" | "at">): Promise<void> {
    const rows = await this.options.repository.allProfiles(trx, ownerId);
    if (rows.some((row) => row.rabbit_id === profile.rabbitId)) return;
    const handles = new Set(rows.filter((row) => row.archived_at === null).map((row) => row.handle));
    const handle = deriveRabbitHandle(name, handles);
    await this.options.repository.insertProfile(trx, ownerId, { ...profile, handle, isMatrixRabbit: false });
  }

  /** Idempotent backfill: one profile per live agent, "The rabbit" for every owner. */
  async reconcile(ownerId: string, force = false): Promise<Map<string, ChatAgent>> {
    const visibleAgents = async (trx?: Transaction<unknown>) => {
      const live = await this.liveAgents(ownerId);
      const hatching = await this.options.repository.unfinishedHatchIds(ownerId, [...live.keys()], trx);
      for (const id of hatching) live.delete(id);
      return { live, hatching };
    };
    const last = this.reconciledAt.get(ownerId);
    if (!force && last !== undefined && this.now().getTime() - last < RECONCILE_INTERVAL_MS) {
      return (await visibleAgents()).live;
    }
    let live = new Map<string, ChatAgent>();
    await this.options.repository.transaction(async (trx) => {
      await this.options.lockOwner(trx, ownerId);
      // Read the agents under the same owner lock agent writes take, so a hatch that just finished is never archived.
      const projection = await visibleAgents(trx);
      live = projection.live;
      const rows = await this.options.repository.allProfiles(trx, ownerId);
      const byId = new Map(rows.map((row) => [row.rabbit_id, row]));
      const liveHandles = new Set(rows.filter((row) => row.archived_at === null).map((row) => row.handle));
      const at = this.now().toISOString();
      const insert = async (rabbitId: string, name: string, isMatrixRabbit: boolean) => {
        const handle = deriveRabbitHandle(isMatrixRabbit ? "the-rabbit" : name, liveHandles);
        liveHandles.add(handle);
        await this.options.repository.insertProfile(trx, ownerId, {
          rabbitId, handle, isMatrixRabbit, at,
          career: isMatrixRabbit ? MATRIX_RABBIT_CAREER : DEFAULT_CAREER,
          look: RabbitLookSchema.parse(isMatrixRabbit ? MATRIX_RABBIT_LOOK : lookFromSeed(botAvatarSeed(rabbitId))),
        });
      };
      if (!byId.has(MATRIX_RABBIT_ID)) await insert(MATRIX_RABBIT_ID, MATRIX_RABBIT_NAME, true);
      for (const agent of live.values()) {
        const row = byId.get(agent.id);
        if (!row) await insert(agent.id, agent.name, false);
        else if (row.archived_at !== null) {
          const handle = liveHandles.has(row.handle) ? deriveRabbitHandle(agent.name, liveHandles) : row.handle;
          liveHandles.add(handle);
          await this.options.repository.setArchived(trx, ownerId, agent.id, null, handle);
        }
      }
      for (const row of rows) {
        // A rolled-back bundle may have backfilled a pending Hatch. Hide it until activation.
        if (!row.is_matrix_rabbit && row.archived_at === null && !live.has(row.rabbit_id) && !projection.hatching.includes(row.rabbit_id)) {
          await this.options.repository.setArchived(trx, ownerId, row.rabbit_id, at);
        }
      }
    });
    this.reconciledAt.delete(ownerId);
    this.reconciledAt.set(ownerId, this.now().getTime());
    while (this.reconciledAt.size > MAX_RECONCILED_OWNERS) this.reconciledAt.delete(this.reconciledAt.keys().next().value!);
    this.options.afterReconcile?.(ownerId);
    return live;
  }

  async list(ownerId: string, query: RabbitListQuery): Promise<RabbitListResponse> {
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const live = await this.reconcile(ownerId);
    const rows = await this.options.repository.page(ownerId, {
      limit: query.limit + 1, after, matrixOnly: query.default, employee: query.employee,
    });
    const page = rows.slice(0, query.limit);
    const now = this.now();
    const signals = await this.options.repository.taskSignals(ownerId, page.map((row) => row.rabbit_id));
    return {
      rabbits: page.flatMap((row) => this.summary(row, live, signals.get(row.rabbit_id), now)),
      nextCursor: rows.length > query.limit ? encodeCursor(page.at(-1)!) : null,
      asOf: now.toISOString(),
    };
  }

  /** Organization membership is checked by the dispatcher before these org-scoped queries run. */
  async listOrganizationEmployees(organizationId: string, query: { limit: number; cursor?: string }): Promise<RabbitListResponse> {
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const rows = await this.options.repository.pageOrganizationEmployees(organizationId, { limit: query.limit + 1, after });
    const page = rows.slice(0, query.limit);
    const now = this.now();
    // Both maps are capped by the SQL page. Load files and status from each row's record owner.
    const byOwner = new Map<string, RabbitProfileRow[]>();
    for (const row of page) {
      const ownerRows = byOwner.get(row.owner_id);
      if (ownerRows) ownerRows.push(row);
      else byOwner.set(row.owner_id, [row]);
    }
    const summaries = new Map<string, RabbitSummary[]>();
    for (const [ownerId, ownerRows] of byOwner) {
      const [live, signals] = await Promise.all([
        this.liveAgents(ownerId),
        this.options.repository.taskSignals(ownerId, ownerRows.map((row) => row.rabbit_id)),
      ]);
      for (const row of ownerRows) summaries.set(row.rabbit_id, this.summary(row, live, signals.get(row.rabbit_id), now));
    }
    return {
      rabbits: page.flatMap((row) => summaries.get(row.rabbit_id) ?? []),
      nextCursor: rows.length > query.limit ? encodeCursor(page.at(-1)!) : null,
      asOf: now.toISOString(),
    };
  }

  async organizationEmployee(organizationId: string, rabbitId: string) {
    const row = await this.options.repository.organizationEmployee(organizationId, rabbitId);
    if (!row) throw new RabbitError("not_found");
    const [live, signals] = await Promise.all([
      this.liveAgents(row.owner_id),
      this.options.repository.taskSignals(row.owner_id, [rabbitId]),
    ]);
    const [summary] = this.summary(row, live, signals.get(rabbitId), this.now());
    if (!summary) throw new RabbitError("not_found");
    return { summary, detail: row };
  }

  async get(ownerId: string, rabbitId: string): Promise<RabbitSummary> {
    const live = await this.reconcile(ownerId);
    const row = await this.options.repository.get(ownerId, rabbitId);
    if (!row) throw new RabbitError("not_found");
    const signals = await this.options.repository.taskSignals(ownerId, [rabbitId]);
    const [summary] = this.summary(row, live, signals.get(rabbitId), this.now());
    if (!summary) throw new RabbitError("not_found");
    return summary;
  }

  /** FR-37: `@pixel` → its live rabbit. Retired rabbits no longer resolve. Owner-scoped only. */
  async resolveHandle(ownerId: string, handle: string): Promise<{ rabbitId: string; name: string; handle: string }> {
    const live = await this.reconcile(ownerId);
    const row = await this.options.repository.byHandle(ownerId, handle.replace(/^@/, "").toLowerCase());
    if (!row) throw new RabbitError("not_found");
    const name = row.is_matrix_rabbit ? MATRIX_RABBIT_NAME : live.get(row.rabbit_id)?.name;
    if (!name) throw new RabbitError("not_found");
    return { rabbitId: row.rabbit_id, name, handle: row.handle };
  }

  private summary(row: RabbitProfileRow, live: Map<string, ChatAgent>, signals: RabbitTaskSignals | undefined, now: Date): RabbitSummary[] {
    const agent = live.get(row.rabbit_id);
    if (!row.is_matrix_rabbit && !agent) return [];
    const needs = deriveRabbitNeeds({
      now,
      pendingQuestions: signals?.questions ?? { blocking: 0, nonBlocking: 0 },
      pendingApprovals: signals?.approvals ?? 0,
      pendingAccountRequests: signals?.accountRequests ?? 0,
      grantsExpiringWithin24h: signals?.grants.expiringWithin24h ?? 0,
      blockedReasons: (signals?.blockedReasons ?? []).flatMap((reason) => {
        const parsed = BotBlockedReasonSchema.safeParse(reason);
        return parsed.success ? [parsed.data] : [];
      }),
      // Spend attribution is not recorded yet (A3 ledger); never treat unknown as zero.
      spentTodayMicroUsd: null,
      dailyBudgetMicroUsd: row.daily_budget_micro_usd === null ? null : Number(row.daily_budget_micro_usd),
      inventory: { usable: signals?.grants.usable ?? 0, total: signals?.grants.total ?? 0 },
      // The record computer answers this request, so its own queue is reachable.
      homeOfflineWithQueuedWork: false,
    });
    const computerId = RabbitComputerIdSchema.safeParse(row.home_computer_id);
    const work = {
      role: row.role, workIdentity: normalizeRabbitWorkIdentity(row.work_identity),
      home: {
        computerId: !row.is_matrix_rabbit && computerId.success ? computerId.data : null,
        label: row.is_matrix_rabbit ? "Everywhere" : this.options.computerLabel,
        kind: "matrix" as const,
        dedicated: row.home_dedicated,
      },
    };
    return [{
      rabbitId: row.rabbit_id,
      handle: row.handle,
      name: row.is_matrix_rabbit ? MATRIX_RABBIT_NAME : agent!.name,
      career: row.career,
      ...work,
      employee: isRabbitEmployee(work),
      isMatrixRabbit: row.is_matrix_rabbit,
      scope: row.scope,
      look: row.look,
      status: deriveRabbitStatus({
        now,
        hatching: false,
        pausedUntil: row.paused_until === null ? null : iso(row.paused_until),
        // The record computer is answering this request, so its own runs are reachable.
        computer: { state: "online" },
        needsBlocking: (signals?.needsBlocking ?? false) || anyNeedBlocking(needs),
        lastTaskFailed: signals?.lastTaskFailed ?? false,
        working: signals?.working ?? false,
      }),
      today: { kind: "unknown" },
      needs,
      revision: Number(row.revision),
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
    }];
  }
}
