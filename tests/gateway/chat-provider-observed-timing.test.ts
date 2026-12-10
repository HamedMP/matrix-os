// Figma 3b.3 step durations (integration lead, Phase 1): OpenCode reports a tool only after it finished, so its
// start and end reach Chat together and every step persisted at receipt time lasted 0 ms. A provider-observed
// time (observedAt) now dates the persisted activity, bounded to the run. Faults caught: durations stay 0 ms; a
// provider clock outside the run (before it started, in the future) skews the timeline; events without a provider
// time change behaviour.
import type { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { canonicalChatToolActivities } from "@matrix-os/contracts";
import { adapter, catalog, owner, principal } from "./chat-orchestrator-test-support.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";

let pglite: KyselyPGlite;
let repository: ChatRepository;
beforeEach(async () => {
  pglite = await createTestPGlite();
  repository = new ChatRepository(pglite.dialect);
  await repository.bootstrap();
});
afterEach(async () => { await repository.kysely.destroy(); });

const BASE = Date.parse("2026-08-26T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

it("dates provider-observed steps by the provider's clock, bounded to the run", async () => {
  await repository.create(owner, { id: "chat_timing", clientRequestId: "req_create_timing", title: "Timing" });
  // The gateway clock: the fake provider moves it, so receipt time is always after what it reports.
  let clock = BASE;
  const provider = adapter(async function* () {
    const started = clock;
    clock += 60_000; // The tools ran for a minute before OpenCode reported them, all at once.
    // A generic tool step (tool.progress: one stored row per event) takes its duration from the provider.
    yield { type: "tool.progress", toolCallId: "tool_read", label: "Read file", status: "running", observedAt: iso(started + 1_000) };
    yield { type: "tool.progress", toolCallId: "tool_read", label: "Read file", status: "completed", observedAt: iso(started + 4_500) };
    // A provider clock before the run started, and one in the future: both are pinned inside the run.
    yield { type: "tool.progress", toolCallId: "tool_skewed", label: "Skewed", status: "running", observedAt: iso(BASE - 3_600_000) };
    yield { type: "tool.progress", toolCallId: "tool_skewed", label: "Skewed", status: "completed", observedAt: iso(clock + 3_600_000) };
    // A typed step (agent.activity: one row, updated in place) starts at the provider's time.
    yield { type: "agent.activity", activityId: "tool_command", kind: "command", label: "Run command", status: "running", observedAt: iso(started + 5_000) };
    yield { type: "agent.activity", activityId: "tool_command", kind: "command", label: "Run command", status: "completed", observedAt: iso(started + 9_000) };
    // No provider time: dated on receipt, as before.
    yield { type: "agent.activity", activityId: "tool_live", kind: "dynamic_tool", label: "Live", status: "running" };
    yield { type: "run.completed", outcome: "completed" };
  });
  const orchestrator = new CanonicalChatOrchestrator({
    repository, catalog: { getCatalog: async () => catalog() },
    adapters: new CanonicalChatProviderRegistry([provider]),
    now: () => new Date(clock),
  });

  await orchestrator.admitTurn(principal, owner, "chat_timing", {
    clientRequestId: "req_timing_turn", baseRevision: 0, parts: [{ type: "text", text: "read it" }],
    selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
  });
  await orchestrator.drain();

  const snapshot = (await repository.exportChat(owner, "chat_timing"))!;
  const run = snapshot.runs[0]!;
  expect(run).toMatchObject({ status: "completed" });
  const runStart = Date.parse(run.startedAt!);
  const steps = new Map(canonicalChatToolActivities(run, snapshot.activities.filter(activity => activity.runId === run.id)).map(step => [step.id, step]));

  const read = steps.get("tool_read")!;
  expect(Date.parse(read.endedAt!) - Date.parse(read.startedAt!)).toBe(3_500);
  expect(read.startedAt).toBe(iso(runStart + 1_000));

  const skewed = steps.get("tool_skewed")!;
  expect(skewed.startedAt).toBe(iso(runStart));
  expect(skewed.endedAt).toBe(iso(clock));

  // The typed step is one row updated in place; its settle time is recorded, so it has a duration too.
  const command = steps.get("tool_command")!;
  expect([command.startedAt, command.endedAt]).toEqual([iso(runStart + 5_000), iso(runStart + 9_000)]);
  expect(steps.get("tool_live")!.startedAt).toBe(iso(clock));
  // observedAt is an ingestion hint only; it is never stored on the activity.
  expect(JSON.stringify(snapshot.activities)).not.toContain("observedAt");
});
