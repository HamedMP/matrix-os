// @vitest-environment jsdom
import { runInNewContext } from "node:vm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  buildAppFrameTalkKeyScript,
  listenForAppFrameTalkKeys,
  subscribeToAppFrameTalkKeys,
} from "../../../shell/src/lib/app-frame-talk-keys";

const token = "ab".repeat(16);
const parentOrigin = "https://shell.example";
const availability = (enabled: boolean) => ({ type: "os:talk-availability", enabled });
const keyPhase = (phase: "down" | "up") => ({ type: "os:talk-key", token, phase });

function startFrameScript() {
  const postMessage = vi.fn();
  const parent = { postMessage };
  const addEventListener = vi.fn<(name: string, handler: (event: object) => void) => void>();
  const preventDefault = vi.fn();
  const currentScript = { remove: vi.fn() };
  const Event = { prototype: { preventDefault, stopImmediatePropagation: vi.fn() } };
  const KeyboardEvent = { prototype: {} };
  for (const property of ["code", "key", "shiftKey", "metaKey", "ctrlKey", "altKey", "repeat"]) {
    Object.defineProperty(KeyboardEvent.prototype, property, {
      get(this: { keys: Record<string, unknown> }) { return this.keys[property]; },
    });
  }
  runInNewContext(buildAppFrameTalkKeyScript({ token, parentOrigin }), {
    window: { parent, addEventListener }, document: { currentScript }, Event, KeyboardEvent,
  });
  const dispatch = (name: string, event: object) => {
    for (const [type, handler] of addEventListener.mock.calls) if (type === name) handler(event);
  };
  const setAvailable = (enabled: boolean, event: object = {}) => dispatch("message", {
    data: availability(enabled), isTrusted: true, source: parent, origin: parentOrigin, ...event,
  });
  const press = (isTrusted = true) => dispatch("keydown", { isTrusted, keys: { code: "Space", ctrlKey: true, shiftKey: true } });
  return { postMessage, preventDefault, setAvailable, press, blur: () => dispatch("blur", { isTrusted: true }) };
}

describe("Web app Talk shortcut availability", () => {
  it("leaves the app shortcut alone until the shell enables Talk in the live document", () => {
    const app = startFrameScript();
    app.press();
    app.setAvailable(true, { origin: "https://other.example" });
    app.setAvailable(true, { isTrusted: false });
    app.setAvailable(true, { source: {} });
    app.press();
    expect(app.preventDefault).not.toHaveBeenCalled();
    expect(app.postMessage).not.toHaveBeenCalled();

    app.setAvailable(true);
    app.press(false);
    app.press();
    app.blur();
    expect(app.preventDefault).toHaveBeenCalledOnce();
    expect(app.postMessage.mock.calls).toEqual([[keyPhase("down"), parentOrigin], [keyPhase("up"), parentOrigin]]);
  });

  it("releases a held shortcut when Talk becomes unavailable and lets the app use it again", () => {
    const app = startFrameScript();
    app.setAvailable(true);
    app.press();
    app.setAvailable(false);
    app.press();
    expect(app.preventDefault).toHaveBeenCalledOnce();
    expect(app.postMessage.mock.calls).toEqual([[keyPhase("down"), parentOrigin], [keyPhase("up"), parentOrigin]]);
  });

  it("updates the existing iframe on availability changes and accepts phases only from its private document", () => {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    onTestFinished(() => iframe.remove());
    const source = iframe.contentWindow!;
    const post = vi.spyOn(source, "postMessage").mockImplementation(() => undefined);
    const dispose = listenForAppFrameTalkKeys(iframe, token);
    expect(dispose).toBeTypeOf("function");
    onTestFinished(() => dispose?.());
    iframe.dispatchEvent(new Event("load"));
    expect(post).toHaveBeenLastCalledWith(availability(false), "*");

    const phase = vi.fn();
    const unsubscribe = subscribeToAppFrameTalkKeys(phase);
    onTestFinished(unsubscribe);
    expect(post).toHaveBeenLastCalledWith(availability(true), "*");
    function receive(data: object, origin = "null") {
      window.dispatchEvent(new MessageEvent("message", { source, origin, data }));
    }
    receive({ ...keyPhase("down"), token: "ff".repeat(16) });
    receive(keyPhase("down"), parentOrigin);
    receive({ ...keyPhase("down"), phase: "hold" });
    expect(phase).not.toHaveBeenCalled();
    receive(keyPhase("down"));
    expect(phase).toHaveBeenCalledExactlyOnceWith("down", iframe);

    dispose?.();
    expect(phase).toHaveBeenLastCalledWith("up", iframe);
    receive(keyPhase("down"));
    expect(phase).toHaveBeenCalledTimes(2);
  });
});
