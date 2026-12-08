import {
  BUILTIN_PROGRAMME_RABBITS,
  CreateProgrammeRequestSchema,
  PROGRAMME_LIMITS,
  PROGRAMME_RABBIT_ROLES,
  type Programme,
  type ProgrammeDetail,
  type ProgrammeRabbit,
  type ProgrammeRabbitRole,
  type UpdateProgrammeRequest,
  type CreateProgrammeRequest,
} from "@matrix-os/contracts/discovery";
import type { DiscoveryDb, DiscoveryProgrammeRabbitsTable, DiscoveryProgrammesTable } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import { newDiscoveryId } from "./ids.js";
import { sql, type Selectable } from "kysely";

/**
 * swarm-stub: client.rabbits.drafts.{create,hatch} from WS-6 (source "discovery").
 * When absent, the programme runs on the built-in personas with the same prompts.
 */
export interface DiscoveryRabbitsPort {
  hatch(input: { programmeId: string; role: ProgrammeRabbitRole; name: string }): Promise<{ draftId: string; rabbitId: string }>;
}

/** Where programmes run: WS-11's org computer, else the creator's own computer (R1). */
export interface DiscoveryHost {
  kind: "org_computer" | "creator_computer";
  label: string;
}

export interface ProgrammeServiceOptions {
  db: DiscoveryDb;
  /** The host computer's owner; every programme row is scoped to it. */
  ownerId: string;
  host: DiscoveryHost;
  rabbits?: DiscoveryRabbitsPort | null;
  now?: () => Date;
  hatchTimeoutMs?: number;
  warn?: (event: string, error: unknown) => void;
}

type ProgrammeRow = Selectable<DiscoveryProgrammesTable>;
type RabbitRow = Selectable<DiscoveryProgrammeRabbitsTable>;

const iso = (value: Date | string) => new Date(value).toISOString();

export function programmeFromRow(row: ProgrammeRow): Programme {
  const teams = typeof row.teams === "string" ? (JSON.parse(row.teams) as string[]) : (row.teams as unknown as string[]);
  return {
    id: row.id,
    title: row.title,
    purpose: row.purpose,
    teams,
    weeks: row.weeks,
    status: row.status,
    host: { kind: row.host_kind, label: row.host_label },
    revision: Number(row.revision),
    startedAt: iso(row.started_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export function rabbitFromRow(row: RabbitRow): ProgrammeRabbit {
  return {
    role: row.role,
    name: row.name,
    rabbitId: row.rabbit_id,
    draftId: row.draft_id,
    hatch: row.hatch,
    status: row.status,
    activity: row.activity_text && row.activity_at ? { text: row.activity_text, at: iso(row.activity_at) } : null,
  };
}

function encodeCursor(row: ProgrammeRow): string {
  return Buffer.from(`${iso(row.created_at)}|${row.id}`).toString("base64url");
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  const match = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\|(dpg_[a-z2-7]{26})$/.exec(decoded);
  if (!match) throw new DiscoveryError("invalid_request");
  return { createdAt: new Date(match[1]!), id: match[2]! };
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("hatch_timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class ProgrammeService {
  private readonly now: () => Date;
  constructor(private readonly options: ProgrammeServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async create(actorId: string, input: CreateProgrammeRequest): Promise<ProgrammeDetail> {
    const body = CreateProgrammeRequestSchema.parse(input);
    const id = newDiscoveryId("programme");
    const at = this.now();
    const hatch = this.options.rabbits ? "pending" : "builtin";
    await this.options.db.transaction().execute(async (trx) => {
      // Creates for one owner are serialised so the cap holds under concurrency.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`discovery_programmes:${this.options.ownerId}`}))`.execute(trx);
      const existing = await trx.selectFrom("discovery_programmes").select((eb) => eb.fn.countAll<string>().as("n")).where("owner_id", "=", this.options.ownerId).executeTakeFirstOrThrow();
      if (Number(existing.n) >= PROGRAMME_LIMITS.programmesPerOwnerMax) throw new DiscoveryError("discovery_capacity");
      await trx
        .insertInto("discovery_programmes")
        .values({
          id,
          owner_id: this.options.ownerId,
          title: body.title,
          purpose: body.purpose,
          teams: JSON.stringify(body.teams),
          weeks: body.weeks,
          status: "active",
          host_kind: this.options.host.kind,
          host_label: this.options.host.label,
          created_by: actorId,
          revision: 1,
          started_at: at,
          created_at: at,
          updated_at: at,
        })
        .execute();
      await trx
        .insertInto("discovery_programme_rabbits")
        .values(PROGRAMME_RABBIT_ROLES.map((role) => ({
          programme_id: id,
          role,
          name: BUILTIN_PROGRAMME_RABBITS[role].name,
          rabbit_id: null,
          draft_id: null,
          hatch,
          status: "idle" as const,
          activity_text: null,
          activity_at: null,
          updated_at: at,
        })))
        .execute();
      await appendDiscoveryEvent(trx, id, "programme.updated", { programmeId: id, revision: 1, status: "active" }, at);
    });
    // Hatching runs after the programme commits; a failure leaves it usable on the built-in persona.
    if (this.options.rabbits) await this.hatchAll(id);
    return this.get(id);
  }

  async retryHatch(programmeId: string, role: ProgrammeRabbitRole): Promise<ProgrammeDetail> {
    await this.get(programmeId);
    if (!this.options.rabbits) throw new DiscoveryError("unavailable");
    const claimed = await this.options.db
      .updateTable("discovery_programme_rabbits")
      .set({ hatch: "pending", updated_at: this.now() })
      .where("programme_id", "=", programmeId)
      .where("role", "=", role)
      .where("hatch", "=", "failed")
      .returning("role")
      .executeTakeFirst();
    if (claimed) await this.hatchOne(programmeId, role);
    return this.get(programmeId);
  }

  private async hatchAll(programmeId: string): Promise<void> {
    for (const role of PROGRAMME_RABBIT_ROLES) await this.hatchOne(programmeId, role);
  }

  private async hatchOne(programmeId: string, role: ProgrammeRabbitRole): Promise<void> {
    const port = this.options.rabbits;
    if (!port) return;
    try {
      const result = await withTimeout(port.hatch({ programmeId, role, name: BUILTIN_PROGRAMME_RABBITS[role].name }), this.options.hatchTimeoutMs ?? 10_000);
      await this.options.db
        .updateTable("discovery_programme_rabbits")
        .set({ hatch: "hatched", rabbit_id: result.rabbitId, draft_id: result.draftId, updated_at: this.now() })
        .where("programme_id", "=", programmeId)
        .where("role", "=", role)
        .where("hatch", "=", "pending")
        .execute();
    } catch (error: unknown) {
      (this.options.warn ?? defaultWarn)("discovery_hatch_failed", error);
      await this.options.db
        .updateTable("discovery_programme_rabbits")
        .set({ hatch: "failed", updated_at: this.now() })
        .where("programme_id", "=", programmeId)
        .where("role", "=", role)
        .where("hatch", "=", "pending")
        .execute();
    }
  }

  async list(cursor: string | undefined, limit: number): Promise<{ items: Programme[]; nextCursor: string | null }> {
    const bounded = Math.min(Math.max(limit, 1), PROGRAMME_LIMITS.listPageMax);
    let query = this.options.db
      .selectFrom("discovery_programmes")
      .selectAll()
      .where("owner_id", "=", this.options.ownerId)
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(bounded + 1);
    if (cursor) {
      const { createdAt, id } = decodeCursor(cursor);
      query = query.where((eb) => eb.or([eb("created_at", "<", createdAt), eb.and([eb("created_at", "=", createdAt), eb("id", "<", id)])]));
    }
    const rows = await query.execute();
    const page = rows.slice(0, bounded);
    return { items: page.map(programmeFromRow), nextCursor: rows.length > bounded ? encodeCursor(page.at(-1)!) : null };
  }

  async getRow(programmeId: string): Promise<ProgrammeRow> {
    const row = await this.options.db
      .selectFrom("discovery_programmes")
      .selectAll()
      .where("id", "=", programmeId)
      .where("owner_id", "=", this.options.ownerId)
      .executeTakeFirst();
    if (!row) throw new DiscoveryError("not_found");
    return row;
  }

  async rabbits(programmeId: string): Promise<ProgrammeRabbit[]> {
    const rows = await this.options.db.selectFrom("discovery_programme_rabbits").selectAll().where("programme_id", "=", programmeId).execute();
    const order = new Map(PROGRAMME_RABBIT_ROLES.map((role, index) => [role, index]));
    return rows.sort((a, b) => order.get(a.role)! - order.get(b.role)!).map(rabbitFromRow);
  }

  async get(programmeId: string): Promise<ProgrammeDetail> {
    const row = await this.getRow(programmeId);
    return { programme: programmeFromRow(row), rabbits: await this.rabbits(programmeId) };
  }

  /** Revision-checked in the UPDATE itself; a stale base gets 409 with the current programme. */
  async update(programmeId: string, body: UpdateProgrammeRequest): Promise<ProgrammeDetail> {
    const at = this.now();
    const updated = await this.options.db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable("discovery_programmes")
        .set((eb) => ({
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.purpose !== undefined ? { purpose: body.purpose } : {}),
          ...(body.teams !== undefined ? { teams: JSON.stringify(body.teams) } : {}),
          ...(body.weeks !== undefined ? { weeks: body.weeks } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          revision: eb("revision", "+", 1) as never,
          updated_at: at,
        }))
        .where("id", "=", programmeId)
        .where("owner_id", "=", this.options.ownerId)
        .where("revision", "=", String(body.baseRevision))
        .returning(["id", "revision", "status"])
        .executeTakeFirst();
      if (!row) return null;
      await appendDiscoveryEvent(trx, programmeId, "programme.updated", { programmeId, revision: Number(row.revision), status: row.status }, at);
      return row;
    });
    if (!updated) {
      const current = await this.get(programmeId);
      throw new DiscoveryError("revision_conflict", { current });
    }
    return this.get(programmeId);
  }

  async activeIds(): Promise<string[]> {
    // Complete by construction: an owner has at most PROGRAMME_LIMITS.programmesPerOwnerMax programmes.
    const rows = await this.options.db.selectFrom("discovery_programmes").select("id").where("owner_id", "=", this.options.ownerId).where("status", "=", "active").limit(PROGRAMME_LIMITS.programmesPerOwnerMax).execute();
    return rows.map((row) => row.id);
  }

  async count(): Promise<number> {
    const row = await this.options.db
      .selectFrom("discovery_programmes")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("owner_id", "=", this.options.ownerId)
      .where("status", "=", "active")
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }
}

function defaultWarn(event: string, error: unknown): void {
  console.warn(`[discovery] ${event}`, error instanceof Error ? error.name : "UnknownError");
}
