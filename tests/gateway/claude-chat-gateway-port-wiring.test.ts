import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createRuntime: vi.fn(() => ({ adapter: { driverKind: "claude_code" } })),
}));
vi.mock("../../packages/gateway/src/chat/claude-native-chat-runtime.js", () => ({ createGatewayClaudeChatRuntime: mocks.createRuntime }));
vi.mock("../../packages/gateway/src/server/initial-chat-adapters.js", () => ({ createInitialChatAdapters: () => [] }));

import { createGatewayChatAdapters } from "../../packages/gateway/src/server/canonical-chat-adapters.js";

// Fault detected: the Claude chat runtime never learned the gateway's port, so a project chat's
// `matrix tasks` fell back to localhost:4000 on a gateway listening elsewhere.
describe("gateway Claude chat runtime composition", () => {
  it("gives the Claude runtime the gateway's own port even without a shared browser", () => {
    createGatewayChatAdapters({
      initial: { homePath: "/owner", dispatcher: {}, rpc: {}, gatewayPort: 4100 },
      providers: [{ providerId: "claude" }], threads: undefined, claude: {},
    } as unknown as Parameters<typeof createGatewayChatAdapters>[0]);
    expect(mocks.createRuntime).toHaveBeenCalledOnce();
    expect(mocks.createRuntime.mock.calls[0]![0]).toMatchObject({ gatewayPort: 4100 });
    expect(mocks.createRuntime.mock.calls[0]![0]).not.toHaveProperty("sharedBrowserGatewayPort");
  });
});
