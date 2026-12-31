import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { AiProviderService } from "../../packages/gateway/src/ai-providers/service.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const step of cleanup.splice(0)) await step(); });

// Fault: a Settings refresh re-read the native catalog but served a cached driver
// verdict, so an owner who just signed in needed a second refresh to see the row.
it("passes a snapshot refresh through to the driver inventory", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "ai-provider-driver-refresh-"));
  const driverInventory = vi.fn(async (_signal: AbortSignal, _options?: { refresh?: boolean }) => []);
  const service = new AiProviderService({ homePath, env: {}, driverInventory });
  cleanup.push(async () => { service.close(); await rm(homePath, { recursive: true, force: true }); });
  await service.getSnapshot({ refresh: true });
  await service.getSnapshot();
  expect(driverInventory.mock.calls.map(([, options]) => options)).toEqual([{ refresh: true }, { refresh: false }]);
});
