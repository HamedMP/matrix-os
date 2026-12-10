import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import { TerminalTabSchema } from "@matrix-os/contracts";
import { WATCHDOG_STALL_MINUTES, type ActivityInboxItem, type StallDetail } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsDatabase } from "./database.js";
import { AgentsError } from "./errors.js";
import type { ProgressProbe } from "./watchdog.js";

export const STALL_AFTER_MS = WATCHDOG_STALL_MINUTES * 60_000;
const SOURCE_REF_MAX = 160;

/** One inbox item per node: a long id is hashed, never cut (a cut id collides and cannot be read back). */
export function stallSourceRef(nodeId: string): string {
  const ref = `stall:${nodeId}`;
  return ref.length <= SOURCE_REF_MAX ? ref : `stall:h:${createHash("sha256").update(nodeId).digest("hex").slice(0, 32)}`;
}

/** Freeze a bounded excerpt for this inspection. The watchdog stores only hashes between reads. */
export async function readStallDetail(options: {
  db: Kysely<AgentsDatabase>;
  ownerId: string;
  now(): Date;
  samples: ReadonlyMap<string, { hash: string | null; at: number; unchanged: boolean }>;
  probe?: ProgressProbe;
  includeCwd?: boolean;
}, item: ActivityInboxItem): Promise<StallDetail> {
  if (item.source !== "watchdog" || item.kind !== "stalled" || item.target.kind !== "terminal" || item.state !== "open") {
    throw new AgentsError("not_found");
  }
  const { db, ownerId } = options;
  const { workspaceId, tabId } = item.target;
  const node = await db.selectFrom("agent_nodes").select(["id", "incarnation", "last_progress_at", "state", "agent_status"])
    .where("owner_id", "=", ownerId).where("workspace_id", "=", workspaceId).where("tab_id", "=", tabId)
    .where("deleted_at", "is", null).orderBy("created_at", "desc").orderBy("id", "desc").limit(1).executeTakeFirst();
  if (!node || node.state !== "live" || node.agent_status !== "working" || stallSourceRef(node.id) !== item.sourceRef) {
    throw new AgentsError("not_found");
  }
  const at = options.now();
  const waiting = await db.selectFrom("agent_wait_edges").select(eb => eb.fn.countAll().as("count"))
    .where("owner_id", "=", ownerId).where("waiter_kind", "=", "node").where("waiter_id", "=", node.id)
    .where("lease_expires_at", ">", at).executeTakeFirstOrThrow();
  const detail: StallDetail = { lastProgressAt: node.last_progress_at.toISOString(), screenState: "unknown",
    sampledAt: null, snapshot: null, waits: Number(waiting.count) };
  const sample = options.samples.get(node.id);
  if (!sample?.unchanged || !sample.hash || at.getTime() - sample.at > STALL_AFTER_MS || !options.probe) return detail;
  let facts;
  try { facts = await options.probe({ workspaceId, tabId }, node.incarnation); }
  catch (error: unknown) {
    console.warn("[agents] stalled pane read unavailable:", error instanceof Error ? error.name : "unknown_error");
    return detail;
  }
  if (options.includeCwd && facts?.cwd !== undefined) {
    const cwd = TerminalTabSchema.shape.cwd.safeParse(facts.cwd);
    if (cwd.success) detail.cwd = cwd.data;
  }
  if (facts?.screen === undefined) return detail;
  const unchanged = createHash("sha256").update(facts.screen).digest("hex") === sample.hash;
  return { ...detail, sampledAt: new Date(sample.at).toISOString(), screenState: unchanged ? "unchanged" : "changed",
    snapshot: unchanged ? facts.screen.slice(-2048).split("\n").slice(-8).join("\n") : null };
}
