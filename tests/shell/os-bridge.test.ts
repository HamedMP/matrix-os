import { runInNewContext } from "node:vm";
import { describe, it, expect, vi } from "vitest";
import {
  decodeBridgeStoredValue,
  encodeBridgeStoredValue,
  handleBridgeMessage,
  buildBridgeScript,
  type BridgeMessage,
  type BridgeHandler,
} from "../../shell/src/lib/os-bridge.js";

function makeMessageEvent(data: BridgeMessage): MessageEvent {
  return new MessageEvent("message", { data });
}

const talkToken = "ab".repeat(16);
const shellOrigin = "https://shell.example";

function runTalkBridge() {
  const postMessage = vi.fn();
  const addEventListener = vi.fn();
  const parent = { postMessage };
  const currentScript = { remove: vi.fn() };
  const preventDefault = vi.fn();
  const stopImmediatePropagation = vi.fn();
  const Event = function () {};
  Event.prototype.preventDefault = preventDefault;
  Event.prototype.stopImmediatePropagation = stopImmediatePropagation;
  const KeyboardEvent = function () {};
  for (const property of ["code", "key", "shiftKey", "metaKey", "ctrlKey", "altKey", "repeat"]) {
    Object.defineProperty(KeyboardEvent.prototype, property, {
      configurable: true,
      get(this: { keys: Record<string, unknown> }) { return this.keys[property]; },
    });
  }
  const frameWindow = { parent, addEventListener };
  runInNewContext(buildBridgeScript("notes", undefined, undefined, undefined, { token: talkToken, parentOrigin: shellOrigin }), {
    window: frameWindow,
    document: {
      currentScript,
      documentElement: { dataset: {} },
      createElement: () => ({}),
      head: { appendChild: vi.fn() },
    },
    Event,
    KeyboardEvent,
  });
  function fire(type: string, keys: KeyboardEventInit = {}, isTrusted = true) {
    for (const [name, listener] of addEventListener.mock.calls) {
      if (name === type) listener({ keys, isTrusted });
    }
  }
  return { postMessage, addEventListener, parent, currentScript, preventDefault, stopImmediatePropagation, fire, KeyboardEvent };
}

describe("OS Bridge", () => {
  describe("bridge storage values", () => {
    it.each([
      ["ordinary text", "ordinary text"],
      ["3", "3"],
      [3, 3],
      [[{ id: "home" }], [{ id: "home" }]],
      [{ enabled: true }, { enabled: true }],
      [null, null],
    ])("round-trips %j without guessing JSON-looking strings", (value, expected) => {
      expect(decodeBridgeStoredValue(encodeBridgeStoredValue(value))).toEqual(expected);
    });

    it("leaves legacy untagged storage untouched", () => {
      expect(decodeBridgeStoredValue('{"items":[]}')).toBe('{"items":[]}');
    });
  });

  describe("handleBridgeMessage", () => {
    it("routes os:generate to kernel with app context prefix", () => {
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn(),
      };

      const event = makeMessageEvent({
        type: "os:generate",
        app: "expense-tracker",
        payload: { context: "show detail for item #3" },
      });

      handleBridgeMessage(event, handler);

      expect(handler.sendToKernel).toHaveBeenCalledWith(
        "[App: expense-tracker] show detail for item #3",
      );
    });

    it("routes os:navigate to kernel with route context", () => {
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn(),
      };

      const event = makeMessageEvent({
        type: "os:navigate",
        app: "notes",
        payload: { route: "/settings", context: "user wants settings page" },
      });

      handleBridgeMessage(event, handler);

      expect(handler.sendToKernel).toHaveBeenCalledWith(
        "[App: notes] Navigate to /settings: user wants settings page",
      );
    });

    it("routes os:navigate without optional context", () => {
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn(),
      };

      const event = makeMessageEvent({
        type: "os:navigate",
        app: "notes",
        payload: { route: "/home" },
      });

      handleBridgeMessage(event, handler);

      expect(handler.sendToKernel).toHaveBeenCalledWith(
        "[App: notes] Navigate to /home",
      );
    });

    it("routes os:read-data to fetchData", () => {
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn(),
      };

      const event = makeMessageEvent({
        type: "os:read-data",
        app: "expense-tracker",
        payload: { key: "expenses" },
      });

      handleBridgeMessage(event, handler);

      expect(handler.fetchData).toHaveBeenCalledWith(
        "read",
        "expense-tracker",
        "expenses",
        undefined,
      );
    });

    it("returns bridge data reads through the request message port", async () => {
      const postMessage = vi.fn();
      const close = vi.fn();
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn().mockResolvedValue('{"items":[]}'),
      };
      const event = {
        data: {
          type: "os:read-data",
          app: "expense-tracker",
          payload: { key: "expenses" },
        },
        ports: [{ postMessage, close }],
      } as unknown as MessageEvent;

      handleBridgeMessage(event, handler);

      await vi.waitFor(() => {
        expect(postMessage).toHaveBeenCalledWith({ ok: true, value: '{"items":[]}' });
      });
      expect(close).toHaveBeenCalledTimes(1);
    });

    it("routes os:write-data to fetchData with value", () => {
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn(),
      };

      const event = makeMessageEvent({
        type: "os:write-data",
        app: "notes",
        payload: { key: "drafts", value: '{"items":[]}' },
      });

      handleBridgeMessage(event, handler);

      expect(handler.fetchData).toHaveBeenCalledWith(
        "write",
        "notes",
        "drafts",
        '{"items":[]}',
      );
    });

    it("ignores unknown message types", () => {
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn(),
      };

      const event = makeMessageEvent({
        type: "os:unknown" as BridgeMessage["type"],
        app: "test",
        payload: {},
      });

      handleBridgeMessage(event, handler);

      expect(handler.sendToKernel).not.toHaveBeenCalled();
      expect(handler.fetchData).not.toHaveBeenCalled();
    });

    it("ignores messages without os: prefix", () => {
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn(),
      };

      const event = new MessageEvent("message", {
        data: { type: "something-else", app: "test", payload: {} },
      });

      handleBridgeMessage(event, handler);

      expect(handler.sendToKernel).not.toHaveBeenCalled();
      expect(handler.fetchData).not.toHaveBeenCalled();
    });

    it("ignores non-object messages", () => {
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn(),
      };

      const event = new MessageEvent("message", { data: "just a string" });

      handleBridgeMessage(event, handler);

      expect(handler.sendToKernel).not.toHaveBeenCalled();
      expect(handler.fetchData).not.toHaveBeenCalled();
    });

    it("rejects bridge messages from unexpected windows when a source is required", () => {
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn(),
      };
      const expectedSource = {} as Window;
      const event = makeMessageEvent({
        type: "os:generate",
        app: "expense-tracker",
        payload: { context: "run hidden command" },
      });

      handleBridgeMessage(event, handler, {
        expectedSource,
        expectedOrigins: new Set(["null"]),
        expectedApp: "expense-tracker",
      });

      expect(handler.sendToKernel).not.toHaveBeenCalled();
    });

    it("rejects bridge messages whose app name does not match the iframe app", () => {
      const handler: BridgeHandler = {
        sendToKernel: vi.fn(),
        fetchData: vi.fn(),
      };
      const event = makeMessageEvent({
        type: "os:generate",
        app: "other-app",
        payload: { context: "run hidden command" },
      });

      handleBridgeMessage(event, handler, {
        expectedOrigins: new Set(["null"]),
        expectedApp: "expense-tracker",
      });

      expect(handler.sendToKernel).not.toHaveBeenCalled();
    });
  });

  describe("buildBridgeScript", () => {
    it.each([
      [{ ctrlKey: true }, { code: "Space" }],
      [{ metaKey: true }, { key: "Meta" }],
      [{ ctrlKey: true }, { key: "Control" }],
      [{ metaKey: true }, { key: "Shift" }],
    ])("captures the talk chord and releases on %j / %j", (modifier, release) => {
      const { addEventListener, fire, postMessage, preventDefault, stopImmediatePropagation } = runTalkBridge();
      expect(addEventListener).toHaveBeenCalledWith("keydown", expect.any(Function), true);
      expect(addEventListener).toHaveBeenCalledWith("keyup", expect.any(Function), true);

      const chord = { code: "Space", shiftKey: true, ...modifier };
      fire("keydown", chord);
      fire("keydown", { ...chord, repeat: true });
      fire("keyup", { code: "KeyA" });
      expect(postMessage.mock.calls).toEqual([[{ type: "os:talk-key", token: talkToken, phase: "down" }, shellOrigin]]);
      fire("keyup", release);
      fire("keyup", { code: "Space" });
      expect(postMessage.mock.calls[1]).toEqual([{ type: "os:talk-key", token: talkToken, phase: "up" }, shellOrigin]);
      expect(postMessage).toHaveBeenCalledTimes(2);
      expect(preventDefault).toHaveBeenCalledTimes(3);
      expect(stopImmediatePropagation).toHaveBeenCalledTimes(3);
    });

    it("releases once when the app iframe blurs while the talk chord is held", () => {
      const { fire, postMessage } = runTalkBridge();
      fire("blur");
      fire("keydown", { code: "Space", shiftKey: true, ctrlKey: true });
      fire("blur");
      fire("blur");
      fire("keyup", { code: "Space" });
      expect(postMessage.mock.calls.map(([message]) => message.phase)).toEqual(["down", "up"]);
    });

    it("hides the token and forwards only browser keyboard events using the captured APIs", () => {
      const { currentScript, fire, parent, postMessage, KeyboardEvent } = runTalkBridge();
      expect(currentScript.remove).toHaveBeenCalledOnce();
      const replacedPostMessage = vi.fn();
      parent.postMessage = replacedPostMessage;
      Object.defineProperty(KeyboardEvent.prototype, "code", { get: () => "Space" });
      const chord = { code: "Space", shiftKey: true, ctrlKey: true };
      fire("keydown", chord, false);
      fire("keydown", { ...chord, repeat: true });
      fire("keydown", { ...chord, code: "KeyA" });
      fire("keydown", { ...chord, altKey: true });
      expect(postMessage).not.toHaveBeenCalled();
      fire("keydown", chord);
      fire("keyup", { code: "Space" }, false);
      expect(postMessage.mock.calls.map(([message]) => message.phase)).toEqual(["down"]);
      fire("keyup", { code: "Space" });
      expect(postMessage.mock.calls.map(([message]) => message.phase)).toEqual(["down", "up"]);
      expect(replacedPostMessage).not.toHaveBeenCalled();
    });

    it("returns a string containing MatrixOS assignment", () => {
      const script = buildBridgeScript("my-app");
      expect(script).toContain("window.MatrixOS");
      expect(script).toContain("my-app");
    });

    it("includes generate function", () => {
      const script = buildBridgeScript("test-app");
      expect(script).toContain("generate");
    });

    it("includes navigate function", () => {
      const script = buildBridgeScript("test-app");
      expect(script).toContain("navigate");
    });

    it("includes readData and writeData", () => {
      const script = buildBridgeScript("test-app");
      expect(script).toContain("readData");
      expect(script).toContain("writeData");
      expect(script).toContain("reject(new Error(\"MatrixOS bridge data request failed\"))");
      expect(script).toContain("decodeStoredValue(e.data.value)");
      expect(script).toContain("encodeStoredValue(value)");
      expect(script).toContain("__matrix_os_value_v1__:");
    });

    it("exposes atomic bulk inserts to sandboxed apps", () => {
      const script = buildBridgeScript("clock");

      expect(script).toContain("bulkInsert: function(table, rows)");
      expect(script).toContain('action: "bulkInsert"');
      expect(script).toContain("appInfo: function()");
      expect(script).toContain('action: "appInfo"');
    });

    it("exposes the owner collaboration API through a bounded parent bridge", () => {
      const script = buildBridgeScript("clock");

      expect(script).toContain("collaboration: {");
      expect(script).toContain("query: function(action)");
      expect(script).toContain("mutate: function(action, expectedRevision)");
      expect(script).toContain("retryMutation: function()");
      expect(script).toContain("onChange: function(callback)");
      expect(script).toContain('type: "os:collaboration-request"');
      expect(script).toContain('kind: "query"');
      expect(script).toContain('kind: "mutate"');
      expect(script).toContain('kind: "retry_mutation"');
      expect(script).toContain("[MatrixOS bridge] collaboration payload serialization failed");
      expect(script).toContain("collaborationChangeCallbacks.length >= 32");
      expect(script).toContain('e.data.type === "os:collaboration-change"');
    });

    it("exposes only the validated authenticated owner identity to collaborative apps", () => {
      const script = buildBridgeScript("clock", undefined, undefined, {
        actorId: "user_owner",
        displayName: "App owner </script>",
      });

      expect(script).toContain('participant: Object.freeze({"actorId":"user_owner","displayName":"App owner \\u003c/script>"})');
      expect(script).not.toContain("App owner </script>");
    });

    it("includes app metadata", () => {
      const script = buildBridgeScript("expense-tracker");
      expect(script).toContain("expense-tracker");
    });

    it("includes optional label forwarding in MatrixOS.service", () => {
      const script = buildBridgeScript("test-app");
      expect(script).toContain("service: function(service, action, params, label)");
      expect(script).toContain("label: label");
    });

    it("routes integration fetches through the parent bridge with timeouts", () => {
      const script = buildBridgeScript("test-app");
      expect(script).toContain('parentFetch("/api/bridge/capabilities", { method: "POST", body: JSON.stringify({ kind: "integrations.list" }) }, 35000)');
      expect(script).toContain("}, 35000).then");
      expect(script).toContain("gatewayFetch: function(url, init, timeoutMs)");
      expect(script).toContain("MatrixOS bridge request unavailable");
    });

    it("accepts a design id and exposes it via MatrixOS.design and data-matrix-design", () => {
      const script = buildBridgeScript("test-app", undefined, "win11");
      expect(script).toContain("win11");
      expect(script).toContain("dataset.matrixDesign");
      expect(script).toContain("design: currentDesign");
    });
  });
});
