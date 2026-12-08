const HOLD_TTL_MS = 60_000;
const MAX_HOLDS = 64;

/** A gateway-local pause while an authorized request stops a run and rewinds its chat. */
export class QueuedChatDispatchHolds {
  private readonly holds = new Map<string, ReturnType<typeof setTimeout>>();

  acquire(key: string, onRelease: () => void): (() => void) | undefined {
    // Keep existing holds intact when the gateway reaches capacity.
    if (this.holds.has(key) || this.holds.size >= MAX_HOLDS) return undefined;
    const release = () => {
      if (this.holds.get(key) !== timer) return;
      clearTimeout(timer);
      this.holds.delete(key);
      onRelease();
    };
    const timer = setTimeout(release, HOLD_TTL_MS);
    timer.unref();
    this.holds.set(key, timer);
    return release;
  }

  has(key: string): boolean {
    return this.holds.has(key);
  }

  close(): void {
    for (const timer of this.holds.values()) clearTimeout(timer);
    this.holds.clear();
  }
}
