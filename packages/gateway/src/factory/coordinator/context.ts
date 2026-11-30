/**
 * What every coordinator module shares: the store, file registry, relay,
 * board, threads, live events and the clock. Built once by `coordinator.ts`.
 */
import { newFactoryId, type FactoryIdPrefix, type FactoryLiveEvent } from "@matrix-os/contracts/factory";
import type { FactoryRegistry } from "../files/registry.js";
import type { FactoryRelay } from "../relay/types.js";
import type { FactoryRepository, RunRow } from "../store/repository.js";
import type { FactoryEventHub } from "./events.js";
import type { RunLock } from "./run-lock.js";
import type { CoordinatorThreadsPort, FactoryBoardPort, FactoryGithubReader } from "./types.js";

export interface CoordinatorContext {
  ownerId: string;
  store: FactoryRepository;
  registry: FactoryRegistry;
  relay: FactoryRelay;
  board: FactoryBoardPort;
  threads: CoordinatorThreadsPort;
  github: FactoryGithubReader | null;
  events: FactoryEventHub;
  now(): Date;
  newId<P extends FactoryIdPrefix>(prefix: P): `${P}_${string}`;
  log(message: string, error?: unknown): void;
  /** Link to a run in Control Tower, for PR bodies. */
  runUrl(runId: string): string | null;
  /** Serialize work on one run in this process (re-entrant). */
  runLock: RunLock;
}

export function defaultLog(message: string, error?: unknown): void {
  const detail = error instanceof Error ? `${error.name}${"code" in error ? `:${String((error as { code: unknown }).code)}` : ""}` : "";
  console.warn(`[factory-coordinator] ${message}${detail ? ` (${detail})` : ""}`);
}

export const defaultNewId = <P extends FactoryIdPrefix>(prefix: P) => newFactoryId(prefix);

export function publishRun(ctx: CoordinatorContext, run: RunRow): void {
  const event: FactoryLiveEvent = { type: "run.updated", runId: run.id, revision: Number(run.revision), at: ctx.now().toISOString() };
  ctx.events.publish({ event, projectId: run.project_id });
}

export function publishStage(ctx: CoordinatorContext, run: Pick<RunRow, "id" | "project_id"> | null, stageRunId: string): void {
  ctx.events.publish({
    event: { type: "stage.updated", runId: run?.id ?? null, stageRunId, at: ctx.now().toISOString() },
    projectId: run?.project_id ?? null,
  });
}

export function factoryActorOf(factoryId: string): string {
  return `factory:${factoryId}`;
}
