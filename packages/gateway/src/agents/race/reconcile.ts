import { sql, type Kysely, type Updateable } from "kysely";
import type { AgentRaceEntriesTable, AgentsDatabase } from "../database.js";

const STARTUP_LIMIT = 200;
const SWEEP_LIMIT = 20;

export function createRaceReconciler(options: {
  db: Kysely<AgentsDatabase>;
  launching: ReadonlyMap<string, unknown>;
  launchedNodeId(ownerId: string, entryId: string): Promise<string | null>;
  confirmStopped(ownerId: string, nodeId: string): Promise<boolean>;
  settle(ownerId: string, entry: { id: string; race_id: string }, update: Updateable<AgentRaceEntriesTable>): Promise<boolean>;
  now(): Date;
}) {
  let liveCursor: string | null = null;
  let terminalCursor: string | null = null;

  return async function reconcile(ownerId?: string): Promise<number> {
    const { db, launching } = options;
    let query = db.selectFrom("agent_race_entries as e").innerJoin("agent_races as r", "r.id", "e.race_id")
      .select(["e.id", "e.node_id", "e.race_id", "e.launch_claimed_at", "r.owner_id", "r.state as race_state"])
      .where("e.state", "=", "pending");
    const inFlight = [...launching.keys()];
    if (inFlight.length > 0) query = query.where("e.id", "not in", inFlight);
    const candidates = query.where((eb) => eb.or([
      eb("r.state", "=", "running"), eb("e.launch_claimed_at", "is not", null),
    ]));
    let live = candidates.where("r.state", "=", "running").orderBy("e.id");
    if (liveCursor) live = live.where("e.id", ">", liveCursor);
    const entries = ownerId === undefined
      ? await live.limit(SWEEP_LIMIT).execute()
      : await candidates.where("r.owner_id", "=", ownerId)
        .orderBy(sql`CASE WHEN r.state = 'running' THEN 0 ELSE 1 END`).orderBy("r.created_at").orderBy("e.id").limit(STARTUP_LIMIT).execute();
    if (ownerId === undefined) {
      liveCursor = entries.length === SWEEP_LIMIT ? entries.at(-1)!.id : null;
      // Page through terminal races independently so a large backlog cannot hide a live race.
      let terminal = candidates.where("r.state", "!=", "running").orderBy("e.id");
      if (terminalCursor) terminal = terminal.where("e.id", ">", terminalCursor);
      const page = await terminal.limit(SWEEP_LIMIT).execute();
      terminalCursor = page.length === SWEEP_LIMIT ? page.at(-1)!.id : null;
      entries.push(...page);
    }

    let settled = 0;
    for (const entry of entries) {
      if (launching.has(entry.id)) continue;
      const owner = entry.owner_id;
      const nodeId = entry.node_id ?? (entry.launch_claimed_at ? await options.launchedNodeId(owner, entry.id) : null);
      const node = nodeId ? await db.selectFrom("agent_nodes").select(["id", "workspace_id", "tab_id"])
        .where("owner_id", "=", owner).where("id", "=", nodeId).executeTakeFirst() : undefined;
      const refs = node ? { node_id: node.id, workspace_id: node.workspace_id, tab_id: node.tab_id } : null;
      // Another gateway may still be preparing or launching this terminal.
      // A periodic sweep can reattach a persisted node, but cannot infer a crash from its absence.
      if (ownerId === undefined && entry.race_state === "running" && !refs) continue;
      if (entry.race_state === "running" && refs) {
        if (await options.settle(owner, entry, { ...refs, state: "running", started_at: options.now() })) settled += 1;
        continue;
      }
      if (refs && !await options.confirmStopped(owner, refs.node_id)) {
        await db.updateTable("agent_race_entries").set(refs).where("id", "=", entry.id).where("state", "=", "pending").execute();
        console.warn("[agents] race agent outlived its race: stop it from Running");
        continue;
      }
      if (await options.settle(owner, entry, { ...refs, state: "failed", failure: "crash", finished_at: options.now() })) settled += 1;
    }
    return settled;
  };
}
