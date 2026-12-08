/** Bounded LRU with a freshness TTL; stale entries stay readable for outage serving (spec 2786). */
export interface CachedValue<T> { value: T; storedAt: number; fresh: boolean }

export class StoreCatalogCache<T> {
  private readonly entries = new Map<string, { value: T; storedAt: number }>();
  constructor(
    readonly maxEntries = 200,
    readonly ttlMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new Error("Invalid cache size");
  }

  get size(): number { return this.entries.size; }

  get(key: string): CachedValue<T> | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { value: entry.value, storedAt: entry.storedAt, fresh: this.now() - entry.storedAt < this.ttlMs };
  }

  set(key: string, value: T): void {
    this.entries.delete(key);
    this.entries.set(key, { value, storedAt: this.now() });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void { this.entries.clear(); }
}
