import { SHARED_BROWSER_INPUT_KEYS, SHARED_BROWSER_INPUT_MODIFIERS, type SharedBrowserBrokerAction } from "@matrix-os/contracts";
import { SharedBrowserError, type SharedBrowserBinding, type SharedBrowserBroker } from "../shared-browser/broker.js";
import { LiveScreenError, type LiveScreen, type ScreenCommand } from "./screen.js";

type Modifier = (typeof SHARED_BROWSER_INPUT_MODIFIERS)[number];
const MODIFIERS = new Set<string>(SHARED_BROWSER_INPUT_MODIFIERS);
const NAMED_KEYS = new Set<string>(SHARED_BROWSER_INPUT_KEYS);

function translate(error: unknown): never {
  if (error instanceof LiveScreenError) throw error;
  if (!(error instanceof SharedBrowserError)) throw error;
  if (error.code === "browser_busy") throw new LiveScreenError("busy");
  if (error.code === "observe_again" || error.code === "browser_changed") throw new LiveScreenError("screen_changed");
  if (error.code === "invalid_action" || error.code === "tab_limit") throw new LiveScreenError("unsupported");
  throw new LiveScreenError("unavailable");
}

/**
 * The Matrix Browser as a Live Control screen. It holds one broker run of kind
 * `live_control`, so the browser's single-writer rule, Pause, Take over and
 * Stop all apply to it, and it cannot drive Chrome while a Chat agent does.
 */
export function createBrowserScreen(options: { broker: SharedBrowserBroker; ownerId: string; sessionId: string }): LiveScreen {
  const { broker } = options;
  const binding: SharedBrowserBinding = { ownerId: options.ownerId, chatId: options.sessionId, runId: options.sessionId, harness: "live_control" };
  const lifetime = new AbortController();
  let grant: ReturnType<SharedBrowserBroker["openRun"]>;
  try { grant = broker.openRun(binding, lifetime.signal); } catch (error: unknown) { translate(error); }
  /** The broker accepts one action per observation, so only the newest reading can be acted on. */
  let latest: { id: string; refs: string[] } | undefined;

  function actionFor(command: ScreenCommand, observationId: string, ref: string | undefined): SharedBrowserBrokerAction {
    switch (command.kind) {
      case "click":
        if (!ref) throw new LiveScreenError("screen_changed");
        return { action: "click", observationId, ref };
      case "type":
        return ref ? { action: "type", observationId, ref, text: command.text } : { action: "insert_text", observationId, text: command.text };
      case "select":
        if (!ref) throw new LiveScreenError("screen_changed");
        return { action: "select", observationId, ref, value: command.option };
      case "scroll":
        return { action: "scroll", observationId, direction: command.direction, steps: command.steps };
      case "open":
        return { action: "navigate", url: command.target };
      case "press": {
        const key = command.keys[command.keys.length - 1]!;
        const modifiers = command.keys.slice(0, -1);
        if (!(NAMED_KEYS.has(key) || /^[a-z0-9]$/.test(key)) || modifiers.some((modifier) => !MODIFIERS.has(modifier))) throw new LiveScreenError("unsupported");
        return { action: "press", observationId, key, ...(modifiers.length ? { modifiers: modifiers as Modifier[] } : {}) } as SharedBrowserBrokerAction;
      }
    }
  }

  return {
    async observe(signal, observeOptions) {
      latest = undefined;
      const result = await broker.execute(binding, { action: "snapshot" }, AbortSignal.any([signal, lifetime.signal])).catch(translate);
      if (!result.success || !result.observationId) throw new LiveScreenError("unavailable");
      const elements = result.elements ?? [];
      latest = { id: result.observationId, refs: elements.map((element) => element.ref) };
      let frame: string | undefined;
      if (observeOptions?.frame) {
        // A picture is a help, not a requirement: the reading stands without it.
        try { frame = (await broker.execute(binding, { action: "capture", observationId: result.observationId }, AbortSignal.any([signal, lifetime.signal]))).frame; }
        catch (error: unknown) { if (!(error instanceof SharedBrowserError)) throw error; }
      }
      return {
        id: result.observationId,
        ...(result.title ? { title: result.title } : {}),
        ...(result.url ? { url: result.url } : {}),
        ...(result.content ? { text: result.content } : {}),
        ...(frame ? { frame } : {}),
        elements: elements.map((element, index) => ({
          index, name: element.name,
          // The snapshot calls a native checkbox or radio a textbox; its state says what it is.
          role: element.role === "textbox" && element.state && /checked/.test(element.state) ? "checkbox" : element.role,
          ...(element.state ? { state: element.state } : {}),
        })),
      };
    },
    async execute(command, target, signal) {
      const reading = latest;
      if (!reading || reading.id !== target.readingId) throw new LiveScreenError("screen_changed");
      const action = actionFor(command, reading.id, target.element ? reading.refs[target.element.index] : undefined);
      latest = undefined;
      const result = await broker.execute(binding, action, AbortSignal.any([signal, lifetime.signal])).catch(translate);
      if (!result.success) throw new LiveScreenError("screen_changed");
    },
    phase() {
      const state = broker.status();
      return state.run?.runId === binding.runId && ["pausing", "paused", "human", "resuming"].includes(state.phase) ? "paused" : "ready";
    },
    async close() {
      lifetime.abort();
      await grant.close();
    },
  };
}
