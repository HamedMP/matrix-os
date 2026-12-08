import { afterEach, expect, it, vi } from "vitest";
import type { IpcMain } from "electron";
import { NativeAppBridge } from "../../desktop/src/main/embeds/native-app-bridge";
import { APP_GENERATE_CHANNEL, createAppGenerateClient } from "@matrix-os/contracts";

const sender = { id: 1, url: "https://gateway.test/apps/brain/" };
// The gateway accepts every task here. `native-app-os.test.ts` covers its refusals.
const accepting = { connect: vi.fn(), readBinding: async () => null, submitTask: async (_document: unknown, _text: string) => true };
function fixture() {
  const generate = vi.fn();
  const bridge = new NativeAppBridge({ authGeneration: () => 0, generate, appOs: accepting, aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(), gatewayOrigin: () => "https://gateway.test" });
  bridge.register(1, "owner/brain", "brain");
  return { bridge, generate };
}
afterEach(() => vi.restoreAllMocks());

it("binds legacy tasks to the registered identity and preserves context", async () => {
  const { bridge, generate } = fixture();
  await bridge.generate(sender, "Read my notes");
  expect(generate).toHaveBeenCalledWith("owner/brain", "Read my notes", expect.any(Function));
});
it("rejects forged identities, navigated and retired views, and malformed context", async () => {
  const { bridge, generate } = fixture();
  for (const context of [null, {}, "", "  ", "x".repeat(32001)]) {
    await expect(bridge.generate(sender, context)).rejects.toThrow();
  }
  for (const invalid of [{ ...sender, id: 2 }, { ...sender, url: "https://evil.test/apps/brain" }, { ...sender, url: "https://gateway.test/apps/other/" }]) {
    await expect(bridge.generate(invalid, "hello")).rejects.toThrow();
  }
  bridge.unregister(1);
  await expect(bridge.generate(sender, "hello")).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});
it("bounds kernel submissions without affecting the new text API", async () => {
  const { bridge, generate } = fixture();
  const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
  for (let i = 0; i < 10; i++) await bridge.generate(sender, "hello");
  await expect(bridge.generate(sender, "hello")).rejects.toThrow("rate limit");
  await expect(bridge.aiGenerate(sender, { prompt: "text" })).resolves.toBeUndefined();
  now.mockReturnValue(160_000);
  await bridge.generate(sender, "hello");
  expect(generate).toHaveBeenCalledTimes(11);
});
it("gives back the place of a task that was refused, so refusals do not use up the minute", async () => {
  const { bridge, generate } = fixture();
  vi.spyOn(Date, "now").mockReturnValue(100_000);
  const submit = vi.spyOn(accepting, "submitTask").mockResolvedValue(false);
  for (let i = 0; i < 12; i++) await expect(bridge.generate(sender, "hello")).rejects.toThrow("refused");
  submit.mockRejectedValue(new Error("offline"));
  await expect(bridge.generate(sender, "hello")).rejects.toThrow("offline");
  submit.mockResolvedValue(true);
  for (let i = 0; i < 10; i++) await bridge.generate(sender, "hello");
  await expect(bridge.generate(sender, "hello")).rejects.toThrow("rate limit");
  expect(generate).toHaveBeenCalledTimes(10);
});
it("does not give a place in this minute back for a task refused from the last one", async () => {
  const { bridge } = fixture();
  const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
  let refuse!: () => void;
  vi.spyOn(accepting, "submitTask").mockReturnValueOnce(new Promise((resolve) => { refuse = () => resolve(false); }));
  const late = bridge.generate(sender, "late");
  now.mockReturnValue(160_000);
  for (let i = 0; i < 10; i++) await bridge.generate(sender, "hello");
  refuse();
  await expect(late).rejects.toThrow("refused");
  await expect(bridge.generate(sender, "hello")).rejects.toThrow("rate limit");
});
it("has the exact kernel text accepted, and refuses a task whose text is too long with its prefix", async () => {
  const { bridge, generate } = fixture();
  const submit = vi.spyOn(accepting, "submitTask");
  await bridge.generate(sender, "hello");
  expect(submit.mock.calls.map(([, text]) => text)).toEqual(["[App: owner/brain] hello"]);
  const longest = "x".repeat(32_000 - "[App: owner/brain] ".length);
  await bridge.generate(sender, longest);
  await expect(bridge.generate(sender, `${longest}x`)).rejects.toThrow();
  expect(submit).toHaveBeenCalledTimes(2);
  expect(generate).toHaveBeenLastCalledWith("owner/brain", longest, expect.any(Function));
});
it("rejects child-frame IPC and normalizes dispatcher failures", async () => {
  const { bridge, generate } = fixture();
  const handle = vi.fn();
  bridge.registerIpc({ handle, on: vi.fn() } as unknown as IpcMain);
  const handler = handle.mock.calls.find(([channel]) => channel === APP_GENERATE_CHANNEL)![1];
  const frame = {};
  const event = { senderFrame: frame, sender: { id: 1, mainFrame: frame, getURL: () => sender.url, isDestroyed: () => false } };
  await expect(handler(event, "hello")).resolves.toEqual({ ok: true });
  await expect(handler({ ...event, senderFrame: {} }, "hello")).rejects.toThrow("App task is unavailable");
  generate.mockImplementation(() => { throw new Error("secret provider error"); });
  await expect(handler(event, "hello")).rejects.toThrow(/^App task is unavailable$/);
});
it("starts no task without gateway admission", async () => {
  const generate = vi.fn();
  const bridge = new NativeAppBridge({ authGeneration: () => 0, generate, aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(), gatewayOrigin: () => "https://gateway.test" });
  bridge.register(1, "owner/brain", "brain");
  await expect(bridge.generate(sender, "hello")).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});
it("starts no task when the view was registered again before the gateway answered", async () => {
  const { bridge, generate } = fixture();
  let accept!: (accepted: boolean) => void;
  vi.spyOn(accepting, "submitTask").mockReturnValue(new Promise((resolve) => { accept = resolve; }));
  const task = bridge.generate(sender, "hello");
  bridge.register(1, "owner/brain", "brain");
  accept(true);
  await expect(task).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});
it("handles asynchronous rejection without changing the legacy void return", async () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const generate = createAppGenerateClient(async () => { throw new Error("private"); });
  expect(generate("hello")).toBeUndefined();
  await Promise.resolve();
  expect(warning).toHaveBeenCalledWith("[app-generate] App task is unavailable", "Error");
});

it("revokes every app capability when the authenticated account generation changes", async () => {
  let generation = 1;
  const generate = vi.fn();
  const aiRequest = vi.fn();
  const request = vi.fn();
  const bridge = new NativeAppBridge({ generate, appOs: accepting, aiRequest, request, gatewayRequest: vi.fn(), gatewayOrigin: () => "https://gateway.test", authGeneration: () => generation });
  bridge.register(1, "brain");
  await bridge.generate(sender, "original account");
  generation = 2;
  await expect(bridge.generate(sender, "another account")).rejects.toThrow();
  await expect(bridge.aiGenerate(sender, { prompt: "another account" })).rejects.toThrow();
  await expect(bridge.query(sender, { action: "count", table: "notes" })).rejects.toThrow();
  expect(generate).toHaveBeenCalledTimes(1);
  expect(aiRequest).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  bridge.register(1, "brain");
  await bridge.generate(sender, "newly registered account");
  expect(generate).toHaveBeenCalledTimes(2);
});
it("waits for a deferred task dispatch so a reopened main window can still receive it", async () => {
  let release!: () => void;
  const generate = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
  const bridge = new NativeAppBridge({ authGeneration: () => 0, generate, appOs: accepting, aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(), gatewayOrigin: () => "https://gateway.test" });
  bridge.register(1, "owner/brain", "brain");
  const handlers = new Map<string, (event: unknown, context: unknown) => Promise<unknown>>();
  bridge.registerIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler), on: vi.fn() } as unknown as IpcMain);
  const frame = {};
  const event = { senderFrame: frame, sender: { id: 1, mainFrame: frame, getURL: () => sender.url, isDestroyed: () => false } };
  let settled = false;
  const pending = handlers.get(APP_GENERATE_CHANNEL)!(event, "Read my notes").then(() => { settled = true; });
  await Promise.resolve();
  expect(settled).toBe(false);
  release();
  await pending;
  generate.mockImplementationOnce(() => Promise.reject(new Error("main window closed")));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await expect(handlers.get(APP_GENERATE_CHANNEL)!(event, "again")).rejects.toThrow("App task is unavailable");
});
it("lets a deferred task check that the same app document under the same session still asks", async () => {
  let generation = 0;
  const generate = vi.fn();
  const bridge = new NativeAppBridge({ authGeneration: () => generation, generate, appOs: accepting, aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(), gatewayOrigin: () => "https://gateway.test" });
  bridge.register(1, "owner/brain", "brain");
  await bridge.generate(sender, "Read my notes");
  const isCurrent = generate.mock.calls[0]![2] as () => boolean;
  expect(isCurrent()).toBe(true);
  generation++;
  expect(isCurrent()).toBe(false);
  generation--;
  bridge.unregister(1);
  expect(isCurrent()).toBe(false);
});
