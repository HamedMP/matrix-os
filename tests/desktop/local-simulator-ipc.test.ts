import { expect, it, vi } from "vitest";
import { registerLocalSimulatorIpc } from "../../desktop/src/main/ipc/local-simulator";

const id = "9a7f27ba-1342-4c75-a620-6e8fe99bd071";
const other = "9a7f27ba-1342-4c75-a620-6e8fe99bd072";
const inventory = Buffer.from(JSON.stringify({ devices: {
  "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
    { udid: id, name: "iPhone 17", state: "Booted", isAvailable: true },
    { udid: other, name: "iPhone 16", state: "Shutdown", isAvailable: true },
  ],
  "com.apple.CoreSimulator.SimRuntime.tvOS-26-0": [
    { udid: other, name: "Apple TV", state: "Booted", isAvailable: true },
  ],
} }));
function mount(platform: NodeJS.Platform) {
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
  const run = vi.fn(async (_args: string[], _maxBytes: number) => inventory);
  const scope = vi.fn((_event: unknown): number | null => 1);
  registerLocalSimulatorIpc({ handle: (name, fn) => { handlers.set(name, fn); } }, { platform, run, scope });
  return { run, scope, list: () => handlers.get("devices:simulator-list")!({}, {}),
    capture: (deviceId: string) => handlers.get("devices:simulator-capture")!({}, { deviceId }) };
}
it("never launches a process for the Linux simulator target", async () => {
  const service = mount("linux");
  expect(await service.list()).toEqual({ status: "unsupported" });
  expect(await service.capture(id)).toEqual({ status: "unsupported" });
  expect(service.run).not.toHaveBeenCalled();
});
it("lists only booted iOS devices and captures the selected UUID to memory", async () => {
  const service = mount("darwin");
  expect(await service.list()).toEqual({ status: "ready", devices: [{ id, name: "iPhone 17", os: "iOS 26.0" }] });
  expect(await service.capture(other)).toEqual({ status: "unavailable" });
  const png = Buffer.from([137,80,78,71,13,10,26,10,0]);
  service.run.mockResolvedValueOnce(inventory).mockResolvedValueOnce(png);
  expect(await service.capture(id)).toEqual({ status: "ready", image: "data:image/png;base64," + png.toString("base64") });
  expect(service.run.mock.lastCall?.[0]).toEqual(["simctl", "io", id, "screenshot", "-"]);
});
it("checks sender and target before executing, and drops replies after an account switch", async () => {
  const service = mount("darwin");
  service.scope.mockReturnValueOnce(null);
  await expect(service.list()).rejects.toThrow("Simulator access denied");
  await expect(service.capture("booted")).rejects.toThrow();
  expect(service.run).not.toHaveBeenCalled();
  service.scope.mockReturnValueOnce(1).mockReturnValueOnce(2);
  await expect(service.list()).rejects.toThrow("Simulator access denied");
});
