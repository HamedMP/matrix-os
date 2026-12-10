import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENTS_STREAM_PATH } from "@matrix-os/contracts/agents-orchestration";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { registerAgentsStreamWebSocket } from "../../../packages/gateway/src/agents/routes/stream-ws.js";
import { createAgentsTestDb, OWNER, terminalItem } from "./support.js";

type Events = { onOpen(event: unknown, ws: FakeSocket): void; onMessage(event: { data: unknown }, ws: FakeSocket): Promise<void>; onClose(): void };
interface FakeSocket { frames: Array<Record<string, unknown>>; closed: { code: number } | null; send(text: string): void; close(code: number): void; raw: { bufferedAmount: number } }
const socket = (): FakeSocket => ({
  frames: [], closed: null, raw: { bufferedAmount: 0 },
  send(text) { this.frames.push(JSON.parse(text)); },
  close(code) { this.closed = { code }; },
});

// Fault detected: the stream route sends events before auth, ignores the cursor, leaks
// subscriptions on close, or accepts malformed client frames.
describe("/ws/agents/stream route", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let enabled = true;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    enabled = true;
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", watchdogAutostart: false });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  function open(query: Record<string, string> = {}) {
    let factory!: (c: unknown) => Events;
    const app = new Hono();
    registerAgentsStreamWebSocket({
      app, context: createAgentsRouteContext({ enabled: async () => enabled, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER] }),
      upgradeWebSocket: ((create: (c: unknown) => Events) => { factory = create; return () => new Response(null); }) as never,
    });
    expect(factory).toBeTypeOf("function");
    const events = factory({ req: { query: (name: string) => query[name] } });
    const ws = socket();
    events.onOpen({}, ws);
    return { events, ws, settle: () => events.onMessage({ data: JSON.stringify({ type: "ping" }) }, ws) };
  }

  it("answers a disabled gate with one error frame and closes", async () => {
    enabled = false;
    const { ws, settle } = open();
    await settle();
    expect(ws.frames).toEqual([{ type: "error", code: "unavailable" }]);
    expect(ws.closed?.code).toBe(1008);
  });

  it("refuses a malformed cursor", async () => {
    const { ws, settle } = open({ after: "not-a-number" });
    await settle();
    expect(ws.frames[0]).toEqual({ type: "error", code: "invalid_frame" });
  });

  it("replays after the cursor, streams new events, closes on a bad frame and releases on close", async () => {
    await services.inbox.upsert(OWNER, terminalItem("w1:t1"));
    await services.stream.settled(OWNER);
    const { events, ws, settle } = open({ after: "0" });
    await settle();
    await services.stream.settled(OWNER);
    expect(ws.frames.some((frame) => frame.type === "event")).toBe(true);
    const before = ws.frames.length;
    await services.inbox.upsert(OWNER, terminalItem("w1:t2"));
    await services.stream.settled(OWNER);
    expect(ws.frames.length).toBeGreaterThan(before);
    await events.onMessage({ data: "{not json" }, ws);
    expect(ws.closed?.code).toBe(1003);
    events.onClose();
    const after = ws.frames.length;
    await services.inbox.upsert(OWNER, terminalItem("w1:t3"));
    await services.stream.settled(OWNER);
    expect(ws.frames.length).toBe(after);
  });
});
