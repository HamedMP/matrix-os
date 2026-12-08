import { expect, it, vi } from "vitest";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import * as sharedAi from "../../packages/gateway/src/collaboration/shared-ai-runtime.js";
import { createGatewayCollaboration } from "../../packages/gateway/src/collaboration/wiring.js";
import { sanitizeSlackSharedRetryParts } from "../../packages/gateway/src/slack/stored-request.js";
import { createSlackMessagingFixture } from "./slack-messaging-fixture.js";

it("registers the receipt sanitizer when the gateway enables shared Chat", async () => {
  const f = await createSlackMessagingFixture();
  const factory = vi.spyOn(sharedAi, "createSharedAiRuntime").mockResolvedValue({
    available: false, shutdown: async () => {},
  });
  const runtime = await createGatewayCollaboration({
    db: f.db, chatRepository: new ChatRepository(f.db), startTimers: false,
    config: { runtimeId: f.ids.runtime, activeKeyId: "test", proofKeys: { test: "a".repeat(32) },
      platformBaseUrl: "https://platform.invalid", serviceToken: "c".repeat(32) },
    providerSnapshotReader: { getSnapshot: async () => { throw new Error("Unexpected provider lookup"); } },
    resolveParticipant: async actorId => ({ actorId, displayName: actorId }),
  });
  try {
    await runtime.enableSharedAi({ homePath: "/tmp", orchestrator: {} as never });
    expect(factory.mock.calls[0]?.[0].sanitizeRetryParts).toBe(sanitizeSlackSharedRetryParts);
  } finally { factory.mockRestore(); await runtime.shutdown(); await f.fixture.destroy(); }
});
