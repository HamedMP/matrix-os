import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsTestDb, OWNER, terminalItem } from "../../gateway/agents/support.js";

/** Spec 2782 performance budget: source change → stream frame p95 < 100 ms (gateway in-process). */
describe("agents stream latency budget", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", watchdogAutostart: false });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("delivers an upsert to a subscriber within 100 ms at p95 (40 changes after warm-up)", async () => {
    const arrivals = new Map<string, number>();
    await services.stream.subscribe(OWNER, null, {
      send: (frame) => {
        if (frame.type !== "event") return;
        const item = (frame.event.payload as { item?: { sourceRef: string } }).item;
        if (item) arrivals.set(item.sourceRef, performance.now());
      },
      close() {},
    });
    for (let warm = 0; warm < 5; warm += 1) await services.inbox.upsert(OWNER, terminalItem(`w0:warm${warm}`));
    await services.stream.settled(OWNER);
    const samples: number[] = [];
    for (let index = 0; index < 40; index += 1) {
      const ref = `w1:t${index}`;
      const started = performance.now();
      await services.inbox.upsert(OWNER, terminalItem(ref));
      await services.stream.settled(OWNER);
      const at = arrivals.get(ref);
      expect(at, ref).toBeDefined();
      samples.push(at! - started);
    }
    samples.sort((a, b) => a - b);
    expect(samples.length).toBe(40);
    expect(samples[Math.floor(samples.length * 0.95)]!).toBeLessThan(100);
  });
});
