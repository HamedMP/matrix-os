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
  updateBirthdayGiftIdeas?(input: { dateId: string; expected: string[] | null; next: string[] }): Promise<
    | { ok: true; giftIdeas: string[] }
    | { ok: false; reason: "stale" | "missing" }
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
export {};
