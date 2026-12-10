interface PeopleSnapshot {
  id: string;
  name: string;
  relation: string | null;
  last_contact_on: string | null;
  last_contact_channel: string | null;
  rhythm_days: number | null;
  birthday: string | null;
  since: string | null;
  notes: string | null;
}

interface MatrixOSDb {
  find(table: string, opts?: {
    where?: Record<string, unknown>;
    orderBy?: Record<string, "asc" | "desc">;
    limit?: number;
    offset?: number;
  }): Promise<Record<string, unknown>[]>;
  findOne(table: string, id: string): Promise<Record<string, unknown> | null>;
  insert(table: string, data: Record<string, unknown>): Promise<{ id: string }>;
  update(table: string, id: string, data: Record<string, unknown>): Promise<{ ok: boolean }>;
  delete(table: string, id: string): Promise<{ ok: boolean }>;
  personalWritesAvailable?(): Promise<boolean>;
  mergePeople?(input: { keep: PeopleSnapshot; duplicate: PeopleSnapshot }): Promise<
    | { ok: true; person: PeopleSnapshot; removedId: string }
    | { ok: false; reason: "stale" | "notes_too_long" }
  >;
  count(table: string, filter?: Record<string, unknown>): Promise<number>;
  onChange(table: string, callback: (e: { table: string }) => void): (() => void) | undefined;
}
interface MatrixOS {
  db?: MatrixOSDb;
  theme?: Record<string, string>;
  app?: { name: string };
  readData?(key: string): Promise<unknown>;
  writeData?(key: string, value: unknown): Promise<void>;
}
declare global {
  interface Window { MatrixOS?: MatrixOS; }
}
export type { PeopleSnapshot };
