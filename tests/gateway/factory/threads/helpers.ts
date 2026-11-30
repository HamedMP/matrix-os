import { vi } from "vitest";
import { newFactoryId, type FactoryRelayMessage } from "@matrix-os/contracts/factory";
import { claimInput, createFactoryStoreFixture, employeeInput, type FactoryStoreFixture } from "../store/helpers.js";
import { createFactoryAgentDelivery, type FactoryAgentDelivery } from "../../../../packages/gateway/src/factory/threads/delivery.js";
import { createFactoryThreads, type FactoryThreads } from "../../../../packages/gateway/src/factory/threads/thread-service.js";
import type { RespondContextSource } from "../../../../packages/gateway/src/factory/threads/respond-context.js";
import type { ThreadCoordinatorPort } from "../../../../packages/gateway/src/factory/threads/types.js";
import type { FactoryRelay, FactoryRelayResult } from "../../../../packages/gateway/src/factory/relay/types.js";
import type { RunRow } from "../../../../packages/gateway/src/factory/store/repository.js";

export interface RecordingRelay extends FactoryRelay {
  sent: Array<{ slot: string; message: FactoryRelayMessage }>;
  respondWith(result: FactoryRelayResult): void;
}

export function recordingRelay(): RecordingRelay {
  let next: FactoryRelayResult = { status: 202, body: { ok: true } };
  const sent: RecordingRelay["sent"] = [];
  return {
    sent,
    respondWith(result) { next = result; },
    async send(slot, message) {
      sent.push({ slot, message });
      return next;
    },
  };
}

export function fakeCoordinator(): ThreadCoordinatorPort & {
  applyCommand: ReturnType<typeof vi.fn>; requestRework: ReturnType<typeof vi.fn>; onQuestionAnswered: ReturnType<typeof vi.fn>;
} {
  return {
    applyCommand: vi.fn(async (_runId: string, command: string) => ({ reply: command === "status" ? "Running implement on Ada." : null })),
    requestRework: vi.fn(async () => undefined),
    onQuestionAnswered: vi.fn(async () => undefined),
  };
}

export const staticRespondContext: RespondContextSource = {
  async build() {
    return {
      role: { id: "engineer", version: 1, content: "---\nschema: matrix.role/v1\n---\nBuild it." }, harness: "claude", model: "default",
      accessSource: "own_login", repo: "HamedMP/matrix-os", branch: null, card: null, threadDigest: "", prior: {},
    };
  },
};

export interface ThreadsFixture extends FactoryStoreFixture {
  relay: RecordingRelay;
  coordinator: ReturnType<typeof fakeCoordinator>;
  delivery: FactoryAgentDelivery;
  threads: FactoryThreads;
  run: RunRow;
  threadId: string;
  employeeId: string;
  /** A stage run on the run, on Ada, in the given status. */
  stage(status: "dispatched" | "accepted" | "running", stageKind?: "implement" | "review" | "checks"): Promise<string>;
}

export async function createThreadsFixture(options: { now?: () => Date } = {}): Promise<ThreadsFixture> {
  const fx = await createFactoryStoreFixture(options.now);
  const relay = recordingRelay();
  const coordinator = fakeCoordinator();
  const delivery = createFactoryAgentDelivery({ store: fx.store, db: fx.db, relay, respondContext: staticRespondContext, now: options.now, log: () => undefined });
  const threads = createFactoryThreads({ store: fx.store, delivery, coordinator, now: options.now, log: () => undefined });
  const card = await fx.card("task_card00001");
  const run = await fx.store.claimRun(claimInput(card.id, card.revision, newFactoryId("run")));
  const { threadId } = await threads.openRunThread(run, { chatId: null });
  const employeeId = "emp_ada000001";
  await fx.store.createEmployee(employeeInput(employeeId, "ada"));
  return {
    ...fx, relay, coordinator, delivery, threads, run, threadId, employeeId,
    async stage(status, stageKind = "implement") {
      const id = newFactoryId("stg");
      await fx.store.createStageRun({
        id, runId: run.id, stageId: stageKind, stageKind, kind: "stage", attempt: 1, employeeId, roleId: "engineer", roleVersion: 1,
        status: "dispatched",
      });
      if (status !== "dispatched") await fx.store.updateStageRun(id, ["dispatched"], { status });
      return id;
    },
  };
}

export const member = (name = "Hamed") => ({ author: `user:${name.toLowerCase()}`, authorName: name, member: true });
export const outsider = (name = "Eve") => ({ author: `external:slack:U${name.toUpperCase()}0001`, authorName: name, member: false });
