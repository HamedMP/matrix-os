import { describe, expect, it } from "vitest";
import { ScopeRuntimeBotCommandSchema } from "@matrix-os/scope-runtime";
import { ROUTED_REVIEW_INSTRUCTION } from "@matrix-os/contracts/slack-bridge";
import {
  BOT_IMAGE_CHUNK_CHARS,
  BotBrokerRequestSchema,
  BotBrokerResponseSchema,
  BotImageChunkSchema,
  BotRunOutcomeSchema,
  BotRunSpecSchema,
  BotWorkerCommandSchema,
} from "@matrix-os/contracts";

const envelope = {
  version: 1, requestId: "018f0ce5-7b4a-7f95-a7c8-acae0dc5c5d1", runtimeHandle: `runtime_${"b".repeat(32)}`,
  executionGeneration: "2", runId: "run_abc",
};
const run = {
  version: 1, kind: "bot.run", runId: "run_abc",
  route: { api: "openai-completions", modelId: "@cf/zai-org/glm-5.3-flash", input: ["text", "image"], contextWindow: 128_000, maxOutputTokens: 16_384 },
  systemPrompt: "You are Research Rabbit.", capabilities: ["artifact.write"], limits: { maxToolActions: 60 },
  turn: { kind: "prompt", text: "hello" },
};

describe("bot worker and broker envelopes", () => {
  it("keeps worker and supervisor image steering ranges bounded and optional", () => {
    const command = { version: 1, kind: "bot.steer", runId: "run_abc", text: "Inspect" };
    for (const schema of [BotWorkerCommandSchema, ScopeRuntimeBotCommandSchema]) {
      expect(schema.safeParse(command).success).toBe(true);
      expect(schema.safeParse({ ...command, imageRange: { start: 1, count: 3 } }).success).toBe(true);
      for (const imageRange of [{ start: 4, count: 1 }, { start: -1, count: 1 }, { start: 0, count: 0 }, { start: 2, count: 3 }, { start: 0, count: 1, path: "/private" }]) {
        expect(schema.safeParse({ ...command, imageRange }).success).toBe(false);
      }
      expect(schema.safeParse({ ...command, images: [{ data: "AAAA", mimeType: "image/png" }] }).success).toBe(false);
    }
  });
  it("accepts gateway-resolved routes and bounded run commands", () => {
    expect(BotWorkerCommandSchema.parse(run).kind).toBe("bot.run");
    expect(BotWorkerCommandSchema.safeParse({ ...run, route: { ...run.route, maxOutputTokens: 32_000 } }).success).toBe(false);
    expect(BotWorkerCommandSchema.safeParse({ ...run, route: { ...run.route, input: ["image"] } }).success).toBe(false);
    expect(BotWorkerCommandSchema.safeParse({ ...run, capabilities: ["artifact.write", "artifact.write"] }).success).toBe(false);
    expect(BotWorkerCommandSchema.safeParse({ ...run, limits: { maxToolActions: 61 } }).success).toBe(false);
    expect(BotWorkerCommandSchema.safeParse({ ...run, baseUrl: "https://api.example.com" }).success).toBe(false);
    expect(BotWorkerCommandSchema.parse({ version: 1, kind: "bot.cancel", runId: "run_abc" }).kind).toBe("bot.cancel");
  });

  it("accepts a trusted smaller generation ceiling without changing the normal tool budget", () => {
    const bounded = { ...run, limits: { maxToolActions: 60, maxInferenceCalls: 12 } };
    expect(BotWorkerCommandSchema.safeParse(bounded).success).toBe(true);
    const { version: _version, kind: _kind, runId: _runId, ...spec } = bounded;
    expect(BotRunSpecSchema.safeParse(spec).success).toBe(true);
    for (const cap of [0, -1, 1.5, 64, "12", null]) {
      expect(BotWorkerCommandSchema.safeParse({ ...run, limits: { maxToolActions: 60, maxInferenceCalls: cap } }).success).toBe(false);
    }
  });

  it("transports large PR references only in single-inference, tool-free review runs", () => {
    const large = "p".repeat(136 * 1024);
    const review = { ...run, route: { ...run.route, maxOutputTokens: 2048 },
      capabilities: [], limits: { maxToolActions: 1, maxInferenceCalls: 1 },
      slackReviewReference: large, turn: { kind: "prompt", text: ROUTED_REVIEW_INSTRUCTION } };
    const { version: _version, kind: _kind, runId: _runId, ...spec } = review;
    expect(BotWorkerCommandSchema.safeParse(review).success).toBe(true);
    expect(BotRunSpecSchema.safeParse(spec).success).toBe(true);
    expect(BotRunSpecSchema.safeParse({ ...spec, capabilities: ["artifact.read"] }).success).toBe(false);
    expect(BotRunSpecSchema.safeParse({ ...spec, turn: { kind: "prompt", text: "summarize" } }).success).toBe(false);
    expect(BotRunSpecSchema.safeParse({ ...spec, limits: { ...spec.limits, maxInferenceCalls: 2 } }).success).toBe(false);
    expect(BotRunSpecSchema.safeParse({ ...spec, slackThreadReference: "Other Slack context" }).success).toBe(false);
    expect(BotRunSpecSchema.safeParse({ ...spec, slackReviewReference: "p".repeat(149 * 1024) }).success).toBe(false);
    expect(BotWorkerCommandSchema.safeParse({ ...review, turn: {
      ...review.turn, images: [{ mimeType: "image/png", data: "AAAA" }],
    } }).success).toBe(false);
    const { slackReviewReference: _patch, ...ordinary } = spec;
    expect(BotRunSpecSchema.safeParse({ ...ordinary, slackThreadReference: large }).success).toBe(false);
    const slackReviewBatch = { index: 1, count: 2 };
    expect(BotRunSpecSchema.safeParse({ ...spec, slackReviewBatch }).success).toBe(true);
    expect(BotWorkerCommandSchema.safeParse({ ...review, slackReviewBatch }).success).toBe(true);
    expect(BotRunSpecSchema.safeParse({ ...ordinary, slackReviewBatch }).success).toBe(false);
    expect(BotRunSpecSchema.safeParse({ ...spec, slackReviewBatch: { index: 2, count: 2 } }).success).toBe(false);
  });

  it("frames bot broker actions with the workload identity and rejects unknown actions", () => {
    expect(BotBrokerRequestSchema.parse({ ...envelope, action: "bot.session.load" }).action).toBe("bot.session.load");
    expect(BotBrokerRequestSchema.parse({ ...envelope, action: "bot.event", event: { seq: 0, event: { type: "assistant_delta", text: "hi" } } }).action).toBe("bot.event");
    expect(BotBrokerRequestSchema.safeParse({ ...envelope, action: "egress.fetch" }).success).toBe(false);
    const session = (bytes: number) => ({ ...envelope, action: "bot.session.save", session: { baseRevision: 1, messages: [{ role: "user", content: "x".repeat(bytes), timestamp: 1 }] } });
    expect(BotBrokerRequestSchema.safeParse(session(400 * 1024)).success).toBe(true);
    expect(BotBrokerRequestSchema.safeParse(session(520 * 1024)).success).toBe(false);
    expect(BotBrokerRequestSchema.safeParse({ ...envelope, action: "bot.session.load", runtimeHandle: "runtime_x" }).success).toBe(false);
    expect(BotBrokerResponseSchema.safeParse({ version: 1, requestId: envelope.requestId, ok: false, code: "postgres_down" }).success).toBe(false);
    expect(BotBrokerRequestSchema.safeParse({ ...envelope, action: "bot.run.load", reviewBatch: 2 }).success).toBe(true);
    expect(BotBrokerRequestSchema.safeParse({ ...envelope, action: "bot.run.load", reviewBatch: 0 }).success).toBe(false);
    expect(BotBrokerRequestSchema.safeParse({ ...envelope, action: "bot.review.result", reviewResult: { index: 0, text: "annotated" } }).success).toBe(true);
    expect(BotBrokerRequestSchema.safeParse({ ...envelope, action: "bot.review.result", reviewResult: { index: 0, text: "水".repeat(3000) } }).success).toBe(false);
  });

  it("reports outcomes with allowlisted statuses only", () => {
    expect(BotRunOutcomeSchema.parse({ runId: "run_abc", status: "waiting_person", sessionRevision: 2, toolActions: 1 }).status).toBe("waiting_person");
    expect(BotRunOutcomeSchema.safeParse({ runId: "run_abc", status: "paused", sessionRevision: 2, toolActions: 1 }).success).toBe(false);
    // A run whose session never loaded reports no revision.
    expect(BotRunOutcomeSchema.parse({ runId: "run_abc", status: "failed", failureCode: "unavailable", toolActions: 0 }).sessionRevision).toBeUndefined();
  });

  it("loads a run as a spec with an image count and reads images in bounded chunks", () => {
    const { version: _version, kind: _kind, runId: _runId, ...fields } = run;
    const spec = { ...fields, turn: { kind: "prompt", text: "look", imageCount: 2 } };
    expect(BotRunSpecSchema.parse(spec).turn).toEqual({ kind: "prompt", text: "look", imageCount: 2 });
    expect(BotRunSpecSchema.safeParse({ ...spec, turn: { ...spec.turn, imageCount: 5 } }).success).toBe(false);
    // Image bytes never travel inline in a loaded run.
    expect(BotRunSpecSchema.safeParse({ ...spec, turn: { kind: "prompt", text: "look", images: [] } }).success).toBe(false);
    expect(BotBrokerRequestSchema.parse({ ...envelope, action: "bot.run.load" }).action).toBe("bot.run.load");
    expect(BotBrokerRequestSchema.parse({ ...envelope, action: "bot.input.image", image: { index: 3, offset: 0 } }).action).toBe("bot.input.image");
    expect(BotBrokerRequestSchema.safeParse({ ...envelope, action: "bot.input.image", image: { index: 4, offset: 0 } }).success).toBe(false);
    expect(BotImageChunkSchema.parse({ mimeType: "image/png", totalChars: 8, data: "AAAA" }).data).toBe("AAAA");
    expect(BotImageChunkSchema.safeParse({ mimeType: "image/png", totalChars: 8, data: "A".repeat(BOT_IMAGE_CHUNK_CHARS + 4) }).success).toBe(false);
    expect(BotImageChunkSchema.safeParse({ mimeType: "image/gif", totalChars: 8, data: "AAAA" }).success).toBe(false);
  });
});
