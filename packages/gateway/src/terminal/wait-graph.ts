// Who waits on whom (spec 2772 X2, quality bar "Deadlock freedom"). Each open
// wait records edges waiter -> target; a wait that would close a cycle is
// refused with the cycle, so agents never wait on each other forever.
// Bounded per owner: 256 open waits, 1,024 edges.
export const MAX_OPEN_WAITS = 256;
export const MAX_WAIT_EDGES = 1_024;

export class WaitCycleError extends Error {
  readonly cycle: string[];
  constructor(cycle: string[]) {
    super("wait would close a cycle");
    this.name = "WaitCycleError";
    this.cycle = cycle;
  }
}

export class WaitCapacityError extends Error {
  constructor() {
    super("too many open waits");
    this.name = "WaitCapacityError";
  }
}

interface OpenWait { id: number; waiter: string; targets: string[] }

export interface OpenWaitHandle {
  release(): void;
  /** Replaces the wait's targets; throws WaitCycleError or WaitCapacityError and changes nothing. */
  update(targets: readonly string[]): void;
}

export class WaitGraph {
  private readonly waits = new Map<number, OpenWait>();
  private nextId = 1;

  get size(): { waits: number; edges: number } {
    let edges = 0;
    for (const wait of this.waits.values()) edges += wait.targets.length;
    return { waits: this.waits.size, edges };
  }

  private successors(node: string): string[] {
    const out: string[] = [];
    for (const wait of this.waits.values()) if (wait.waiter === node) out.push(...wait.targets);
    return out;
  }

  /** A path target ->* waiter through open waits, if one exists. */
  private pathBack(from: string, to: string): string[] | null {
    const parent = new Map<string, string | null>([[from, null]]);
    const queue = [from];
    while (queue.length > 0) {
      const node = queue.shift()!;
      if (node === to) {
        const path: string[] = [];
        for (let at: string | null = node; at !== null; at = parent.get(at) ?? null) path.unshift(at);
        return path;
      }
      for (const next of this.successors(node)) {
        if (!parent.has(next)) { parent.set(next, node); queue.push(next); }
      }
    }
    return null;
  }

  /**
   * Opens a wait. Throws WaitCycleError (with the cycle, waiter first and last)
   * when a target already waits, directly or not, on the waiter.
   */
  begin(waiter: string, targets: readonly string[]): OpenWaitHandle {
    const unique = [...new Set(targets)];
    this.checkCycles(waiter, unique);
    if (this.waits.size >= MAX_OPEN_WAITS || this.size.edges + unique.length > MAX_WAIT_EDGES) throw new WaitCapacityError();
    const id = this.nextId++;
    const wait: OpenWait = { id, waiter, targets: unique };
    this.waits.set(id, wait);
    return {
      release: () => { this.waits.delete(id); },
      // A wait whose targets change (a children wait gaining or losing children) keeps
      // its edges equal to what it watches; a new target that closes a cycle throws and
      // leaves the edges as they were.
      update: (next) => {
        if (this.waits.get(id) !== wait) return;
        const nextUnique = [...new Set(next)];
        const added = nextUnique.filter((target) => !wait.targets.includes(target));
        this.checkCycles(waiter, added);
        if (this.size.edges - wait.targets.length + nextUnique.length > MAX_WAIT_EDGES) throw new WaitCapacityError();
        wait.targets = nextUnique;
      },
    };
  }

  private checkCycles(waiter: string, targets: readonly string[]): void {
    for (const target of targets) {
      if (target === waiter) throw new WaitCycleError([waiter, waiter]);
      const back = this.pathBack(target, waiter);
      if (back) throw new WaitCycleError([waiter, ...back]);
    }
  }

  /** Shutdown: every open wait ends (callers resolve them as runtime_unavailable). */
  clear(): void {
    this.waits.clear();
  }
}
