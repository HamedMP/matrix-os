import { afterEach, expect, it, vi } from "vitest";
import { createProviderWorkflowService, type ProviderWorkflowAdapter } from "../../packages/gateway/src/ai-providers/provider-workflows.js";

const request = { harnessInstanceId: "codex", kind: "login" as const, method: "device_code" as const, idempotencyKey: "first" };
const adapter = (start: ProviderWorkflowAdapter["start"]): ProviderWorkflowAdapter => ({ harnessInstanceId: "codex", harness: "codex", displayName: "codex",
  installState: "installed", loginMethods: ["device_code"], apiKeyProviders: ["openai"], install: false, uninstall: false, start, verifyKey: vi.fn(async () => {}) });
afterEach(() => { vi.useRealTimers(); });

// Fault: a failed, ambiguous launch whose cleanup failed stayed protected forever
// because expiry skips finished operations, so every later sign-in hit a conflict.
it("retries pending cleanup for a failed launch and releases admission once it drains", async () => {
  let clock = new Date("2026-12-07T12:00:00Z");
  const cleanup = vi.fn().mockRejectedValueOnce(new Error("tab not found yet")).mockResolvedValue(undefined);
  let launches = 0;
  const native = adapter(async ({ registerCleanup }) => {
    launches += 1;
    if (launches === 1) { registerCleanup(cleanup); throw new Error("lost createTab reply"); }
    return { cancel: async () => {} };
  });
  const service = createProviderWorkflowService({ ownerId: "owner", now: () => clock, adapters: [native] });
  expect((await service.start("owner", request)).state).toBe("failed");
  await expect(service.start("owner", { ...request, idempotencyKey: "too-soon" })).rejects.toThrow("conflict");
  expect(cleanup).toHaveBeenCalledTimes(1);
  clock = new Date("2026-12-07T12:00:31Z");
  expect((await service.start("owner", { ...request, idempotencyKey: "after-retry" })).state).toBe("running");
  expect(cleanup).toHaveBeenCalledTimes(2);
  await service.close();
});
