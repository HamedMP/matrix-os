/**
 * Thread messages a stage accepted but has not started typing, kept on disk (spec 2730 "Failure modes"). Ids are
 * written before the runner answers 202 and cleared before a batch starts typing, so after a hard crash the next
 * start reports exactly the accepted, never-typed ids as `messages_untyped` and the thread delivers them again.
 */
import { mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { MessageIdSchema, StageRunIdSchema } from "@matrix-os/contracts/factory";
import { writePrivateFile } from "./stage-inputs.js";

/** Pending queue (100) plus messages held before the tab opens (100). */
const MAX_IDS = 200;

export interface MessageLedger {
  /** Record ids before the delivery is acknowledged; returns the ids that were not recorded yet. Throws when full. */
  add(stageRunId: string, ids: readonly string[]): Promise<string[]>;
  remove(stageRunId: string, ids: readonly string[]): Promise<void>;
  /** The stage run ended and its untyped ids were reported: forget them all. */
  clear(stageRunId: string): Promise<void>;
  read(stageRunId: string): Promise<string[]>;
  /** Stage runs that still have a ledger file. */
  stageRunIds(): Promise<string[]>;
}

export function createMessageLedger(homePath: string): MessageLedger {
  const dir = join(homePath, "factory", "message-ledger");
  const file = (stageRunId: string) => {
    if (!StageRunIdSchema.safeParse(stageRunId).success) throw new Error("Invalid stage run id");
    return join(dir, `${stageRunId}.json`);
  };
  // One read-modify-write at a time, so two deliveries never overwrite each other's ids.
  let chain: Promise<unknown> = Promise.resolve();

  async function read(stageRunId: string): Promise<string[]> {
    try {
      const parsed: unknown = JSON.parse(await readFile(file(stageRunId), "utf8"));
      return Array.isArray(parsed) ? parsed.filter((id) => MessageIdSchema.safeParse(id).success).slice(0, MAX_IDS) : [];
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code === "ENOENT" || error instanceof SyntaxError) return [];
      throw error;
    }
  }

  function update<T>(stageRunId: string, change: (ids: string[]) => { ids: string[]; value: T }): Promise<T> {
    const next = chain.then(async () => {
      const { ids, value } = change(await read(stageRunId));
      if (ids.length === 0) {
        await rm(file(stageRunId), { force: true });
        return value;
      }
      await mkdir(dir, { recursive: true, mode: 0o700 });
      // Written aside and renamed into place: a crash mid-write never leaves a torn file that reads as empty.
      await writePrivateFile(`${file(stageRunId)}.tmp`, JSON.stringify(ids));
      await rename(`${file(stageRunId)}.tmp`, file(stageRunId));
      return value;
    });
    chain = Promise.allSettled([next]); // the caller sees the failure; the next update still runs
    return next;
  }

  return {
    add: (stageRunId, ids) => update(stageRunId, (have) => {
      const fresh = [...new Set(ids)].filter((id) => !have.includes(id));
      if (have.length + fresh.length > MAX_IDS) throw new Error("Message ledger is full");
      return { ids: [...have, ...fresh], value: fresh };
    }),
    remove: (stageRunId, ids) => update(stageRunId, (have) => ({ ids: have.filter((id) => !ids.includes(id)), value: undefined })),
    clear: (stageRunId) => update(stageRunId, () => ({ ids: [], value: undefined })),
    read: (stageRunId) => chain.then(() => read(stageRunId)),
    async stageRunIds() {
      const names = await readdir(dir).catch((error: unknown) => {
        if ((error as { code?: unknown }).code === "ENOENT") return [] as string[];
        throw error;
      });
      return names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).filter((id) => StageRunIdSchema.safeParse(id).success);
    },
  };
}
