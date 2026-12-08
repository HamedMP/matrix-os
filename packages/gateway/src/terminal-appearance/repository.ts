// The account's terminal appearance (spec 2772 B1, "Postgres"). One row per
// owner on the primary computer; every write is revision-checked in the UPDATE
// itself, and a replayed mutation id is a no-op.
import { Kysely, sql, type ColumnType, type Dialect, type Selectable } from "kysely";
import {
  applyTerminalAppearancePatch,
  DEFAULT_TERMINAL_APPEARANCE,
  TerminalAppearanceSchema,
  type PatchTerminalAppearanceRequest,
  type TerminalAppearance,
  type TerminalAppearanceDocument,
} from "@matrix-os/contracts/terminal-appearance";

const RECENT_MUTATION_LIMIT = 64;
const SCHEMA_VERSION = 1;

interface TerminalAppearanceTable {
  owner_type: "user";
  owner_id: string;
  revision: ColumnType<number, number | undefined, number>;
  schema_version: number;
  document: ColumnType<unknown, unknown, unknown>;
  recent_mutation_ids: ColumnType<unknown, unknown | undefined, unknown>;
  created_at: ColumnType<Date | string, Date | string | undefined, Date | string>;
  updated_at: ColumnType<Date | string, Date | string | undefined, Date | string>;
}

interface TerminalAppearanceDatabase {
  terminal_appearance: TerminalAppearanceTable;
}

export class TerminalAppearanceConflictError extends Error {
  readonly latestRevision: number;
  constructor(latestRevision: number) {
    super("terminal appearance conflict");
    this.name = "TerminalAppearanceConflictError";
    this.latestRevision = latestRevision;
  }
}

function jsonb(value: unknown) {
  return sql`${JSON.stringify(value)}::jsonb`;
}

function parseJson(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mutationIds(row: Selectable<TerminalAppearanceTable>): string[] {
  const parsed = parseJson(row.recent_mutation_ids);
  return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string").slice(-RECENT_MUTATION_LIMIT) : [];
}

function toDocument(row: Selectable<TerminalAppearanceTable>): TerminalAppearanceDocument {
  // A stored document that no longer parses (older shape) reads as the defaults merged with what still parses.
  const stored = TerminalAppearanceSchema.safeParse(parseJson(row.document));
  return {
    revision: row.revision,
    appearance: stored.success ? stored.data : DEFAULT_TERMINAL_APPEARANCE,
    updatedAt: iso(row.updated_at),
  };
}

/** What the legacy `terminal-global.json` contributes on the first read (expand → migrate). */
export interface LegacyAppearanceImport {
  themeSource?: TerminalAppearance["themeSource"];
  pinnedThemeId?: string;
  font?: Partial<TerminalAppearance["font"]>;
  cursor?: Partial<TerminalAppearance["cursor"]>;
}
export type LegacyTerminalAppearance = () => Promise<LegacyAppearanceImport | null>;

export class TerminalAppearanceRepository {
  private readonly kysely: Kysely<TerminalAppearanceDatabase>;
  private readonly ownsConnection: boolean;
  private bootstrapped: Promise<void> | null = null;

  constructor(source: Dialect | Kysely<unknown>) {
    if (source instanceof Kysely) {
      this.kysely = source as unknown as Kysely<TerminalAppearanceDatabase>;
      this.ownsConnection = false;
    } else {
      this.kysely = new Kysely<TerminalAppearanceDatabase>({ dialect: source });
      this.ownsConnection = true;
    }
  }

  /** Creates the table once; reads and writes call it, so wiring need not await startup. */
  bootstrap(): Promise<void> {
    this.bootstrapped ??= this.createTable().catch((error: unknown) => {
      this.bootstrapped = null;
      throw error;
    });
    return this.bootstrapped;
  }

  private async createTable(): Promise<void> {
    await sql`
      CREATE TABLE IF NOT EXISTS terminal_appearance (
        owner_type TEXT NOT NULL CHECK (owner_type = 'user'),
        owner_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        schema_version INTEGER NOT NULL DEFAULT 1,
        document JSONB NOT NULL,
        recent_mutation_ids JSONB NOT NULL DEFAULT '[]',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_type, owner_id)
      )
    `.execute(this.kysely);
  }

  /** Only a repository that created its own connection closes it. */
  async destroy(): Promise<void> {
    if (this.ownsConnection) await this.kysely.destroy();
  }

  private async read(ownerId: string): Promise<Selectable<TerminalAppearanceTable> | undefined> {
    return this.kysely.selectFrom("terminal_appearance").selectAll()
      .where("owner_type", "=", "user").where("owner_id", "=", ownerId).executeTakeFirst();
  }

  /** The owner's document; the first read imports the legacy file once (ON CONFLICT DO NOTHING). */
  async get(ownerId: string, legacy?: LegacyTerminalAppearance): Promise<TerminalAppearanceDocument> {
    await this.bootstrap();
    const existing = await this.read(ownerId);
    if (existing) return toDocument(existing);
    let imported: LegacyAppearanceImport | null = null;
    try {
      imported = (await legacy?.()) ?? null;
    } catch (error: unknown) {
      console.warn("[terminal-appearance] legacy preferences unreadable:", error instanceof Error ? error.name : "UnknownError");
    }
    const initial = TerminalAppearanceSchema.safeParse({
      ...DEFAULT_TERMINAL_APPEARANCE,
      ...imported,
      font: { ...DEFAULT_TERMINAL_APPEARANCE.font, ...imported?.font },
      cursor: { ...DEFAULT_TERMINAL_APPEARANCE.cursor, ...imported?.cursor },
    });
    await this.kysely.insertInto("terminal_appearance").values({
      owner_type: "user",
      owner_id: ownerId,
      revision: 1,
      schema_version: SCHEMA_VERSION,
      document: jsonb(initial.success ? initial.data : DEFAULT_TERMINAL_APPEARANCE),
      recent_mutation_ids: jsonb([]),
    }).onConflict((conflict) => conflict.columns(["owner_type", "owner_id"]).doNothing()).execute();
    const row = await this.read(ownerId);
    if (!row) throw new Error("terminal appearance row missing after insert");
    return toDocument(row);
  }

  /**
   * One revision-checked UPDATE. A stale `baseRevision` changes nothing and
   * throws TerminalAppearanceConflictError with the latest revision.
   */
  async patch(ownerId: string, request: PatchTerminalAppearanceRequest): Promise<TerminalAppearanceDocument> {
    await this.bootstrap();
    const current = await this.read(ownerId);
    if (!current) throw new TerminalAppearanceConflictError(0);
    const ids = mutationIds(current);
    if (ids.includes(request.mutationId)) return toDocument(current);
    if (current.revision !== request.baseRevision) throw new TerminalAppearanceConflictError(current.revision);
    const next = applyTerminalAppearancePatch(toDocument(current).appearance, request.patch);
    const updated = await this.kysely.updateTable("terminal_appearance")
      .set({
        document: jsonb(next),
        revision: sql`revision + 1`,
        recent_mutation_ids: jsonb([...ids, request.mutationId].slice(-RECENT_MUTATION_LIMIT)),
        updated_at: sql`now()`,
      })
      .where("owner_type", "=", "user")
      .where("owner_id", "=", ownerId)
      .where("revision", "=", request.baseRevision)
      .returningAll()
      .executeTakeFirst();
    if (updated) return toDocument(updated);
    const latest = await this.read(ownerId);
    // A concurrent retry of this same mutation may have landed between our read and UPDATE.
    if (latest && mutationIds(latest).includes(request.mutationId)) return toDocument(latest);
    throw new TerminalAppearanceConflictError(latest?.revision ?? 0);
  }
}
