import { TASK_LIMITS, type AssignedTasksPage, type AssignedTasksQuery, type Task, type TaskSource } from "@matrix-os/contracts/tasks";
import { BotIntegrationError } from "../bots/integration-client.js";
import { boundedOperation } from "../bounded-operation.js";
import type { BoardTaskReader } from "./board-reader.js";
import { externalAccounts, readAccountIssues, type ExternalRow, type IntegrationReader } from "./external-issues.js";

/** Every provider read for one list shares this deadline. */
export const ASSIGNED_TASKS_TIMEOUT_MS = 15_000;
/** Linear and GitHub rows are reused for this long, so paging and the chips do not call the providers again. */
export const EXTERNAL_CACHE_MS = 30_000;
const CACHE_MAX = 8;

export class AllTaskSourcesFailedError extends Error {
  constructor() { super("Every task source failed"); this.name = "AllTaskSourcesFailedError"; }
}

function warn(source: string, error: unknown): void {
  // Allowlisted codes and error names only: provider text never reaches logs or replies.
  const code = error instanceof BotIntegrationError ? error.code : error instanceof Error ? error.name : "UnknownError";
  console.warn("[tasks] source unavailable", { source, code });
}

interface ExternalSnapshot { rows: ExternalRow[]; attempted: number; failed: number }
interface Snapshot { tasks: Task[]; sources: TaskSource[] }

/**
 * The merged, bounded list behind `tasks.sources.list` and `tasks.assigned.list` (spec 2797): board tasks
 * first, then Linear and GitHub issues. A Linear issue a board task already links is listed once, as the
 * board task (which can start an agent). A failing or unconnected source leaves the others.
 */
export function createAssignedTasks(deps: { integrations: IntegrationReader | null; board: BoardTaskReader | null; now?: () => number }) {
  const now = deps.now ?? Date.now;
  // At most CACHE_MAX owners (one on a personal computer), each kept EXTERNAL_CACHE_MS; oldest evicted first.
  const cache = new Map<string, { at: number; value: Promise<ExternalSnapshot> }>();

  async function readExternal(ownerId: string, signal: AbortSignal): Promise<ExternalSnapshot> {
    const client = deps.integrations;
    if (!client) return { rows: [], attempted: 0, failed: 0 };
    let accounts: ReturnType<typeof externalAccounts>;
    try {
      accounts = externalAccounts(await client.inventory(ownerId, signal));
    } catch (error: unknown) {
      warn("integrations", error);
      return { rows: [], attempted: 1, failed: 1 };
    }
    const results = await Promise.allSettled(accounts.map((account) => readAccountIssues(client, ownerId, account, signal)));
    const rows: ExternalRow[] = [];
    let failed = 0;
    results.forEach((result, index) => {
      if (result.status === "fulfilled") rows.push(...result.value);
      else { failed++; warn(accounts[index]!.service, result.reason); }
    });
    return { rows, attempted: accounts.length, failed };
  }

  function external(ownerId: string, signal: AbortSignal): Promise<ExternalSnapshot> {
    const at = now();
    for (const [key, entry] of cache) if (at - entry.at >= EXTERNAL_CACHE_MS) cache.delete(key);
    const cached = cache.get(ownerId);
    if (cached) return cached.value;
    const value = readExternal(ownerId, signal);
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(ownerId, { at, value });
    // A list where a source failed is not reused: the next read tries again.
    value.then((snapshot) => { if (snapshot.failed > 0 && cache.get(ownerId)?.value === value) cache.delete(ownerId); },
      (error: unknown) => {
        warn("integrations", error);
        if (cache.get(ownerId)?.value === value) cache.delete(ownerId);
      });
    return value;
  }

  async function snapshot(ownerId: string, signal?: AbortSignal): Promise<Snapshot> {
    return boundedOperation(async (bounded) => {
      const [board, outside] = await Promise.all([
        deps.board ? deps.board.read(ownerId).then((value) => {
          if (value.failed > 0) console.warn("[tasks] boards unavailable", { failed: value.failed, read: value.read });
          return value;
        }, (error: unknown) => { warn("board", error); return null; }) : Promise.resolve(undefined),
        external(ownerId, bounded),
      ]);
      const attempted = (deps.board ? 1 : 0) + outside.attempted;
      const failed = (board === null ? 1 : 0) + outside.failed;
      if (attempted > 0 && failed === attempted) throw new AllTaskSourcesFailedError();
      const linked = new Set((board?.rows ?? []).flatMap((row) => (row.linkedKey ? [row.linkedKey] : [])));
      const rows = [
        ...(board?.rows ?? []),
        ...outside.rows.filter((row) => !(row.source.kind === "linear" && linked.has(row.task.key))),
      ];
      const tasks: Task[] = [];
      const seen = new Set<string>();
      const sources = new Map<string, TaskSource>();
      for (const row of rows) {
        if (tasks.length >= TASK_LIMITS.tasksMax) break;
        if (seen.has(row.task.id)) continue;
        seen.add(row.task.id);
        tasks.push(row.task);
        if (!sources.has(row.source.id) && sources.size < TASK_LIMITS.sourcesMax) sources.set(row.source.id, row.source);
      }
      return { tasks, sources: [...sources.values()] };
    }, ASSIGNED_TASKS_TIMEOUT_MS, signal);
  }

  return {
    async sources(ownerId: string, signal?: AbortSignal): Promise<{ items: TaskSource[] }> {
      return { items: (await snapshot(ownerId, signal)).sources };
    },
    async page(ownerId: string, query: AssignedTasksQuery, signal?: AbortSignal): Promise<AssignedTasksPage> {
      const { tasks } = await snapshot(ownerId, signal);
      const rows = query.source ? tasks.filter((task) => task.sourceId === query.source) : tasks;
      const start = query.cursor ? Number(query.cursor) : 0;
      const end = start + TASK_LIMITS.pageSize;
      return { items: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
    },
  };
}
export type AssignedTasks = ReturnType<typeof createAssignedTasks>;
