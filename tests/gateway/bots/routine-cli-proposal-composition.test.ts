import { afterEach, beforeEach, expect, it } from "vitest";
import { createRoutineCliProposals, type RoutineCliProposalDependencies } from "../../../packages/gateway/src/bots/routine-cli-proposals.js";
import type { CanonicalChatTransportFrame } from "@matrix-os/contracts";
import { createCanonicalChatEventStream } from "../../../packages/gateway/src/chat/event-stream.js";
import { createBotStateDatabase, OWNER } from "./bot-state-support.js";
import { admitFixtureRun } from "./routine-chat-origin-support.js";
import { proposalFixture } from "./routine-cli-proposal-support.js";
import { scope } from "./routine-cli-request-support.js";

let data: Awaited<ReturnType<typeof createBotStateDatabase>>, f: Awaited<ReturnType<typeof proposalFixture>>;
beforeEach(async () => { data = await createBotStateDatabase(); f = await proposalFixture(data.db); });
afterEach(async () => { try { await f?.close(); } finally { await data?.destroy(); } });

it.each(["transaction", "canonical read", "policy"] as const)("rejects missing or invalid %s before proposal registration", kind => {
  const deps: RoutineCliProposalDependencies = { db: f.db, scope, transact: f.transact, sources: f.sources,
    targets: f.targets, authorizeTarget: async () => true, approvals: f.approvals, registry: f.registry,
    canonical: { repository: { get: f.chats.get.bind(f.chats), findTurnAdmission: f.chats.findTurnAdmission.bind(f.chats),
      findQueuedAdmission: f.chats.findQueuedAdmission.bind(f.chats) }, orchestrator: f.transport } };
  const invalid = kind === "transaction" ? { ...deps, transact: undefined } : kind === "canonical read"
    ? { ...deps, canonical: { ...deps.canonical, repository: { ...deps.canonical.repository, get: undefined } } }
    : { ...deps, authorizeTarget: "not a callable policy" };
  expect(() => createRoutineCliProposals(invalid as never)).toThrowError(expect.objectContaining({ code: "unavailable" }));
});

it("delivers the first approval live and replays expiry to the original Chat", async () => {
  const owner = { type: "personal" as const, ownerId: OWNER };
  await admitFixtureRun(f);
  await admitFixtureRun(f, "chat_unrelated", "run_unrelated");
  const stream = createCanonicalChatEventStream({ repository: f.chats });
  const frames: CanonicalChatTransportFrame[] = [];
  const foreignFrames: CanonicalChatTransportFrame[] = [];
  const sink = (events: CanonicalChatTransportFrame[]) => ({ send: (frame: CanonicalChatTransportFrame) => {
    events.push(frame);
    return true;
  }, close() {} });
  try {
    const live = await stream.open({ principal: f.principal, sink: sink(frames) });
    await stream.open({ principal: { ...f.principal, userId: "other-owner" }, sink: sink(foreignFrames) });
    await f.submit();
    await f.canonical.drain();
    const approval = await f.db.selectFrom("bot_interactions").selectAll().executeTakeFirstOrThrow();
    const requested = frames.find(frame => frame.type === "chat.event" &&
      frame.event.chatId === "chat_source" && frame.event.eventType === "interaction.requested");
    expect(requested).toMatchObject({ type: "chat.event", event: { chatId: "chat_source", eventType: "interaction.requested" } });
    if (requested?.type !== "chat.event") throw new Error("Missing original Chat approval notification");
    live.onClose();
    f.state.clock = new Date(approval.expires_at).toISOString();
    expect(await f.interactions.expireDue(OWNER)).toBe(1);
    const replay: CanonicalChatTransportFrame[] = [];
    await stream.open({ principal: f.principal, cursor: requested.event.cursor, sink: sink(replay) });
    expect(replay).toContainEqual(expect.objectContaining({ type: "chat.event",
      event: expect.objectContaining({ chatId: "chat_source", eventType: "interaction.resolved" }) }));
    expect(replay.at(-1)).toMatchObject({ type: "chat.replay.end" });
    expect(foreignFrames.filter(frame => frame.type === "chat.event")).toEqual([]);
    const events = (await f.chats.replayOutbox(owner, { afterCursor: 0, limit: 100 }))
      .filter(row => row.eventType.startsWith("interaction."));
    expect(events.filter(event => event.chatId !== approval.chat_id)).toMatchObject([
      { chatId: "chat_source", eventType: "interaction.requested", payload: { chatId: "chat_source" } },
      { chatId: "chat_source", eventType: "interaction.resolved", payload: { chatId: "chat_source" } },
    ]);
    expect(events.filter(event => event.chatId === "chat_source").map(event => event.payload))
      .toEqual([{ chatId: "chat_source" }, { chatId: "chat_source" }]);
  } finally { stream.shutdown(); }
});
