import { randomBytes } from "node:crypto";

/** The platform proxy ends requests after 30 s; a model turn can take longer, so compose runs as a turn the shell polls. */
export type ComposeTurnState =
  | { status: "running" }
  | { status: "done"; viewId: string; revision: number; summary: string }
  | { status: "failed"; error: string };

interface Turn {
  ownerId: string;
  state: ComposeTurnState;
  updatedAt: number;
}

export const COMPOSE_TURN_ID = /^ct_[a-f0-9]{24}$/;
const MAX_TURNS = 256;
const TURN_TTL_MS = 10 * 60_000;

/** In-memory, owner-scoped, capped at 256 turns with a 10-minute TTL; oldest finished turns go first. */
export class ComposeTurns {
  private readonly turns = new Map<string, Turn>();

  start(ownerId: string, work: () => Promise<ComposeTurnState>, now = Date.now()): string {
    this.sweep(now);
    const id = `ct_${randomBytes(12).toString("hex")}`;
    this.turns.set(id, { ownerId, state: { status: "running" }, updatedAt: now });
    void work().then((state) => this.finish(id, state), () => this.finish(id, { status: "failed", error: "Something went wrong. Try again." }));
    return id;
  }

  get(ownerId: string, id: string): ComposeTurnState | null {
    const turn = this.turns.get(id);
    return turn && turn.ownerId === ownerId ? turn.state : null;
  }

  private finish(id: string, state: ComposeTurnState): void {
    const turn = this.turns.get(id);
    if (turn) this.turns.set(id, { ...turn, state, updatedAt: Date.now() });
  }

  private sweep(now: number): void {
    for (const [id, turn] of this.turns) {
      if (now - turn.updatedAt > TURN_TTL_MS) this.turns.delete(id);
    }
    while (this.turns.size >= MAX_TURNS) {
      const oldest = [...this.turns].find(([, turn]) => turn.state.status !== "running") ?? [...this.turns][0];
      if (!oldest) break;
      this.turns.delete(oldest[0]);
    }
  }
}
