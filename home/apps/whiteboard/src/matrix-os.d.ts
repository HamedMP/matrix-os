interface MatrixOSDb {
  find(table: string, opts?: {
    where?: Record<string, unknown>;
    columns?: readonly string[];
    orderBy?: Record<string, "asc" | "desc">;
    limit?: number;
    offset?: number;
  }): Promise<Record<string, unknown>[]>;
  saveWhiteboardScene?(input: Record<string, unknown>): Promise<{ ok: boolean }>;
  findOne(table: string, id: string): Promise<Record<string, unknown> | null>;
  insert(table: string, data: Record<string, unknown>): Promise<{ id: string }>;
  update(table: string, id: string, data: Record<string, unknown>): Promise<{ ok: boolean }>;
  delete(table: string, id: string): Promise<{ ok: boolean }>;
  count(table: string, filter?: Record<string, unknown>): Promise<number>;
  onChange(table: string, callback: (e: { table: string }) => void): () => void;
}
interface MatrixOS {
  db?: MatrixOSDb;
  whiteboardDrafts?: import("@matrix-os/contracts/whiteboard-drafts").WhiteboardDraftApi;
  sharedWhiteboard?: boolean;
  shareWhiteboard?(boardId: string): void;
  theme?: Record<string, string>;
  app?: { name: string };
  readData?(key: string): Promise<unknown>;
  writeData?(key: string, value: unknown): Promise<void>;
  // External APIs are CSP-blocked from the iframe; proxy GETs to an allowlisted
  // host through the gateway. Allowlist lives in the gateway (/api/bridge/proxy).
  proxyFetch?(url: string): Promise<unknown>;
}
declare global {
  interface Window { MatrixOS?: MatrixOS; }
}
export {};
