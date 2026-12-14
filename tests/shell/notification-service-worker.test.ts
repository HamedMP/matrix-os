import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { appDomainServiceWorkerResponse } from "../../packages/platform/src/app-domain-service-worker.js";

const origin = "https://app.matrix-os.com";
const id = "cf4f2e93-af30-4c08-9b1d-3e58dc5a413f";
const data = { id, target: { type: "chat", chatId: "chat_example" }, handle: "alice", runtimeSlot: "review" };

describe.each([
  ["VPS shell", () => readFile("shell/public/service-worker.js", "utf8")],
  ["app domain", () => appDomainServiceWorkerResponse().text()],
] as const)("%s notification clicks", (_label, loadWorker) => {
  async function click(payload: unknown, windows: unknown[] = []) {
    const listeners = new Map<string, (event: unknown) => void>();
    const openWindow = vi.fn(async () => null);
    const close = vi.fn();
    const waits: Promise<unknown>[] = [];
    runInNewContext(await loadWorker(), {
      URL, console,
      self: {
        addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
        location: { origin },
        clients: { matchAll: async () => windows, openWindow },
      },
    });
    const onClick = listeners.get("notificationclick");
    expect(onClick, "the deployed service worker handles OS notification clicks").toBeTypeOf("function");
    onClick?.({ notification: { close, data: payload }, waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    await Promise.all(waits);
    return { close, openWindow };
  }

  it("reopens the exact originating computer, runtime slot and chat", async () => {
    const result = await click(data);
    expect(result.close).toHaveBeenCalledOnce();
    expect(result.openWindow).toHaveBeenCalledWith(
      `${origin}/vm/alice?runtime=review&chat=chat_example&notification=${id}`,
    );
  });

  it("navigates and focuses the same runtime tab, leaving a different runtime alone", async () => {
    const unrelated = { url: `${origin}/vm/alice?runtime=main`, navigate: vi.fn(), focus: vi.fn() };
    const tab = { url: `${origin}/vm/alice?runtime=review&old=value`, navigate: vi.fn(), focus: vi.fn() };
    tab.navigate.mockResolvedValue(tab);
    const result = await click(data, [unrelated, tab]);
    expect(unrelated.navigate).not.toHaveBeenCalled();
    expect(tab.navigate).toHaveBeenCalledWith(`${origin}/vm/alice?runtime=review&chat=chat_example&notification=${id}`);
    expect(tab.focus).toHaveBeenCalledOnce();
    expect(result.openWindow).not.toHaveBeenCalled();
  });

  it.each([
    { ...data, id: "../etc" },
    { ...data, handle: "other.example/.." },
    { ...data, runtimeSlot: "review#fragment" },
    { ...data, target: { type: "chat", chatId: "chat_a?x=b" } },
    { id, url: "https://unrelated.example" },
  ])("rejects malformed or URL-shaped notification data", async (malformed) => {
    const result = await click(malformed);
    expect(result.openWindow).not.toHaveBeenCalled();
  });
});
