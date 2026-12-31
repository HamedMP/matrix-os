import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SharedBrowserBrokerActionSchema, SharedBrowserMcpActionInputSchema, SharedBrowserStateSchema } from "../../packages/contracts/src/shared-browser.js";
import { createSharedBrowserBroker, type SharedBrowserDriverResult } from "../../packages/gateway/src/shared-browser/broker.js";
import { rig } from "../helpers/shared-browser-cdp.js";

// Outcome: a Live Control run can press keys, scroll and type into the focused
// field of the page it just observed; Chat agents cannot, and none of it ever
// reaches a page that is waiting for the owner's credentials.
const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true }))); });

function broker() {
  const driver = {
    execute: vi.fn(async (input: { action: string }): Promise<SharedBrowserDriverResult> => (input.action === "snapshot" ? { success: true, observationId: "obs-1" } : { success: true })),
    invalidateObservation: vi.fn(), detach: vi.fn(async () => {}),
  };
  const instance = createSharedBrowserBroker({ ownerId: "owner", driver, setHumanControl: async () => {}, runTtlMs: 60_000, drainTimeoutMs: 100 });
  return { driver, instance };
}
const live = { ownerId: "owner", chatId: "lc-1", runId: "run-live", harness: "live_control" as const };
const chat = { ownerId: "owner", chatId: "chat-1", runId: "run-chat", harness: "pi" as const };
const press = { action: "press" as const, observationId: "obs-1", key: "enter" };

describe("keyboard and wheel input contract", () => {
  it("is accepted by the broker schema and absent from the tool schema Chat agents are given", () => {
    expect(SharedBrowserBrokerActionSchema.parse({ ...press, modifiers: ["meta", "shift"] })).toHaveProperty("key", "enter");
    expect(SharedBrowserBrokerActionSchema.parse({ action: "scroll", observationId: "obs-1", direction: "down", steps: 3 })).toHaveProperty("steps", 3);
    expect(SharedBrowserBrokerActionSchema.parse({ action: "snapshot" })).toEqual({ action: "snapshot" });
    for (const action of ["press", "scroll", "insert_text"]) {
      expect(SharedBrowserMcpActionInputSchema.safeParse({ action, observationId: "obs-1" }).success).toBe(false);
    }
  });
  it.each([
    { action: "press", observationId: "obs-1", key: "F5" },
    { action: "press", observationId: "obs-1", key: "enter", modifiers: ["hyper"] },
    { action: "press", key: "enter" }, // input must name the observation it follows
    { action: "scroll", observationId: "obs-1", direction: "down", steps: 500 },
    { action: "insert_text", observationId: "obs-1", text: "" },
    { action: "insert_text", observationId: "obs-1", text: "x".repeat(1001) },
  ])("refuses %j", (action) => {
    expect(SharedBrowserBrokerActionSchema.safeParse(action).success).toBe(false);
  });
  it("names a Live Control run in the state other clients read", () => {
    const state = { phase: "agent", revision: 1, needsObservation: false, run: { chatId: "lc-1", runId: "run-live", harness: "live_control" } };
    expect(SharedBrowserStateSchema.parse(state).run?.harness).toBe("live_control");
  });
});

describe("broker authority for input", () => {
  it("lets a Live Control run press a key only on the observation it just took", async () => {
    const { driver, instance } = broker();
    const controller = new AbortController();
    instance.openRun(live, controller.signal);
    try {
      await expect(instance.execute(live, press, controller.signal)).rejects.toMatchObject({ code: "observe_again" });
      await instance.execute(live, { action: "snapshot" }, controller.signal);
      await expect(instance.execute(live, press, controller.signal)).resolves.toMatchObject({ success: true });
      // One input, then the page must be read again before the next.
      await expect(instance.execute(live, press, controller.signal)).rejects.toMatchObject({ code: "observe_again" });
      expect(driver.execute.mock.calls.map((call) => call[0].action)).toEqual(["snapshot", "press"]);
      expect(instance.status().run).toMatchObject({ harness: "live_control" });
    } finally { await instance.close(); }
  });
  it("refuses the same input from a Chat agent run before it reaches Chrome", async () => {
    const { driver, instance } = broker();
    const controller = new AbortController();
    instance.openRun(chat, controller.signal);
    try {
      await instance.execute(chat, { action: "snapshot" }, controller.signal);
      for (const action of [press, { action: "scroll" as const, observationId: "obs-1", direction: "down" as const, steps: 1 }, { action: "insert_text" as const, observationId: "obs-1", text: "hi" }]) {
        await expect(instance.execute(chat, action, controller.signal)).rejects.toMatchObject({ code: "invalid_action" });
      }
      expect(driver.execute.mock.calls.map((call) => call[0].action)).toEqual(["snapshot"]);
    } finally { await instance.close(); }
  });
});

describe("Chrome driver input", () => {
  async function observed() {
    const made = await rig();
    homes.push(made.homePath);
    await made.driver.execute({ action: "tab_new", url: "http://127.0.0.1:8730/invoices" }, made.signal);
    const snapshot = await made.driver.execute({ action: "snapshot" }, made.signal);
    const sent = () => made.fake.messages.filter((row) => typeof row.method === "string" && row.method.startsWith("Input."));
    return { ...made, observationId: snapshot.observationId!, sent };
  }

  it("presses a chord as one key down and up with its modifiers", async () => {
    const { driver, signal, observationId, sent } = await observed();
    await expect(driver.execute({ action: "press", observationId, key: "a", modifiers: ["meta", "shift"] }, signal)).resolves.toMatchObject({ success: true });
    expect(sent().map((row) => [row.method, row.params.type, row.params.key, row.params.modifiers])).toEqual([
      ["Input.dispatchKeyEvent", "rawKeyDown", "a", 12],
      ["Input.dispatchKeyEvent", "keyUp", "a", 12],
    ]);
  });
  it("types a plain key as a character and Enter as a line break", async () => {
    const { driver, signal, observationId, sent } = await observed();
    await driver.execute({ action: "press", observationId, key: "x" }, signal);
    await driver.execute({ action: "press", observationId, key: "enter" }, signal);
    expect(sent().filter((row) => row.params.type !== "keyUp").map((row) => [row.params.type, row.params.key, row.params.text, row.params.windowsVirtualKeyCode])).toEqual([
      ["keyDown", "x", "x", 88],
      ["keyDown", "Enter", "\r", 13],
    ]);
  });
  it("scrolls the page with a wheel event inside the viewport", async () => {
    const { driver, signal, observationId, sent } = await observed();
    await driver.execute({ action: "scroll", observationId, direction: "up", steps: 2 }, signal);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].params).toMatchObject({ type: "mouseWheel", deltaX: 0, deltaY: -240, x: 640, y: 400 });
  });
  it("inserts text into the focused field", async () => {
    const { driver, signal, observationId, sent } = await observed();
    await driver.execute({ action: "insert_text", observationId, text: "see you at 5" }, signal);
    expect(sent().map((row) => [row.method, row.params.text])).toEqual([["Input.insertText", "see you at 5"]]);
  });
  it("sends nothing when the observation is stale", async () => {
    const { driver, signal, sent } = await observed();
    await expect(driver.execute({ action: "press", observationId: "some-older-observation", key: "enter" }, signal)).rejects.toMatchObject({ code: "observe_again" });
    expect(sent()).toEqual([]);
  });
  it("sends nothing once the page shows a credential or owner checkpoint", async () => {
    const { driver, fake, signal, observationId, sent } = await observed();
    fake.setHandoff(true);
    for (const action of [
      { action: "press" as const, observationId, key: "a" },
      { action: "insert_text" as const, observationId, text: "hunter2" },
      { action: "scroll" as const, observationId, direction: "down" as const, steps: 1 },
    ]) {
      await expect(driver.execute(action, signal)).rejects.toMatchObject({ code: "observe_again" });
    }
    expect(sent()).toEqual([]);
  });
});

describe("a picture of the observed page", () => {
  const capture = { action: "capture" as const, observationId: "obs-1" };
  it("is a Live Control read that leaves the observation usable, and is refused to Chat agents", async () => {
    const { driver, instance } = broker();
    driver.execute.mockImplementation(async (input: { action: string }) => (input.action === "snapshot" ? { success: true, observationId: "obs-1" } : input.action === "capture" ? { success: true, frame: "AAAAAAAA" } : { success: true }));
    const controller = new AbortController();
    instance.openRun(live, controller.signal);
    try {
      await expect(instance.execute(live, capture, controller.signal)).rejects.toMatchObject({ code: "observe_again" });
      await instance.execute(live, { action: "snapshot" }, controller.signal);
      await expect(instance.execute(live, capture, controller.signal)).resolves.toMatchObject({ success: true, frame: "AAAAAAAA" });
      // Looking does not use up the observation: the command that follows still runs.
      await expect(instance.execute(live, press, controller.signal)).resolves.toMatchObject({ success: true });
    } finally { await instance.close(); }
    const other = broker();
    const chatController = new AbortController();
    other.instance.openRun(chat, chatController.signal);
    try {
      await other.instance.execute(chat, { action: "snapshot" }, chatController.signal);
      await expect(other.instance.execute(chat, capture, chatController.signal)).rejects.toMatchObject({ code: "invalid_action" });
    } finally { await other.instance.close(); }
  });

  async function observed() {
    const made = await rig();
    homes.push(made.homePath);
    await made.driver.execute({ action: "tab_new", url: "http://127.0.0.1:8730/invoices" }, made.signal);
    const snapshot = await made.driver.execute({ action: "snapshot" }, made.signal);
    return { ...made, observationId: snapshot.observationId! };
  }
  it("captures the visible page as a small JPEG", async () => {
    const { driver, fake, signal, observationId } = await observed();
    await expect(driver.execute({ action: "capture", observationId }, signal)).resolves.toMatchObject({ success: true, frame: "AAAAAAAA" });
    const sent = fake.messages.find((row) => row.method === "Page.captureScreenshot");
    expect(sent.params).toMatchObject({ format: "jpeg", captureBeyondViewport: false, clip: { x: 0, y: 0, width: 1280, height: 800, scale: 0.5 } });
    expect(sent.params.quality).toBeLessThanOrEqual(40);
  });
  it("takes no picture of a page that shows a credential or owner checkpoint", async () => {
    const { driver, fake, signal, observationId } = await observed();
    fake.setHandoff(true);
    await expect(driver.execute({ action: "capture", observationId }, signal)).rejects.toMatchObject({ code: "observe_again" });
    expect(fake.messages.some((row) => row.method === "Page.captureScreenshot")).toBe(false);
  });
  it.each([[undefined], [""], ["not base64!"], [42]])("rejects a malformed picture (%j) instead of passing it on", async (data) => {
    const { driver, fake, signal, observationId } = await observed();
    fake.setScreenshot(data);
    await expect(driver.execute({ action: "capture", observationId }, signal)).rejects.toMatchObject({ code: "browser_unavailable" });
  });
});
