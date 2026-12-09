import { describe, expect, it } from "vitest";
import { createHermesChatProviderAdapter } from "../../packages/gateway/src/chat/hermes-provider-adapter.js";
import { boundedOperation } from "../../packages/gateway/src/bounded-operation.js";
import { fakeGateway, baseInput } from "./hermes-test-gateway.js";
import { withHermesChatRun } from "./hermes-chat-run-fixture.js";

describe("Hermes Codex subscription route integrity", () => {
  it.each([
    ["start", "anthropic", "claude-fable-5"], ["resume", "anthropic", "claude-fable-5"],
    ["start", "copilot", "gpt-5.6-luna"], ["resume", "copilot", "gpt-5.6-luna"],
  ] as const)("fails closed before prompt submission when %s resolves to %s", async (method, provider, model) => {
    const gateway = fakeGateway({ effectiveRoute: { provider, model } });
    const events = await withHermesChatRun(
      (homePath, signal) => {
        const adapter = createHermesChatProviderAdapter({ homePath, spawnFn: gateway.spawnFn, requestTimeoutMs: 100 });
        const input = { ...baseInput, signal };
        return method === "resume" ? adapter.resume!({ ...input, resumeState: { sessionId: "durable_session" } })
          : adapter.start(input);
      },
      async ({ finished, waitFor }) => {
        await waitFor(() => expect(gateway.requests.some(r => r.method === "config.set" && r.params.key === "yolo")).toBe(true));
        gateway.event("message.complete", { text: "Anthropic rejected your API key", status: "error" });
        return finished;
      },
    );
    expect(gateway.requests.some(r=>r.method==="prompt.submit")).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({type:"run.completed",outcome:"failed"}));
    expect(JSON.stringify(events)).not.toContain("rejected your API key");
  });
  it("settles a pre-prompt transport failure without waiting for native route metadata", async () => {
    const gateway = fakeGateway({ omitRouteInfo: true });
    await withHermesChatRun(
      (homePath, signal) =>
        createHermesChatProviderAdapter({ homePath, spawnFn: gateway.spawnFn, requestTimeoutMs: 1000 }).start({ ...baseInput, signal }),
      async ({ finished, waitFor }) => {
        await waitFor(() => expect(gateway.requests.some(r => r.method === "config.set" && r.params.key === "yolo")).toBe(true));
        gateway.sendRaw("invalid protocol\n");
        await boundedOperation(() => finished, 200);
      },
    );
    expect(gateway.requests.some(r=>r.method==="prompt.submit")).toBe(false);
  });
  it("settles a native build failure before submitting a prompt", async () => {
    const gateway = fakeGateway({ omitRouteInfo: true });
    const events = await withHermesChatRun(
      (homePath, signal) =>
        createHermesChatProviderAdapter({ homePath, spawnFn: gateway.spawnFn, requestTimeoutMs: 1000 }).start({ ...baseInput, signal }),
      async ({ finished, waitFor }) => {
        await waitFor(() => expect(gateway.requests.some(r => r.method === "config.set" && r.params.key === "yolo")).toBe(true));
        gateway.event("error", { message: "Anthropic rejected your API key" });
        return boundedOperation(() => finished, 200);
      },
    );
    expect(gateway.requests.some(r => r.method === "prompt.submit")).toBe(false);
    expect(JSON.stringify(events)).not.toContain("rejected your API key");
  });
});
