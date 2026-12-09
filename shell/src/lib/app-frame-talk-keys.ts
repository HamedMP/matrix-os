import { z } from "zod/v4";

const TALK_KEY_TYPE = "os:talk-key";
const TALK_AVAILABILITY_TYPE = "os:talk-availability";
const AVAILABILITY_CHANGED = "matrix:talk-shortcut-availability";
const TALK_KEY_TOKEN_BYTES = 16;
const TalkKeyMessageSchema = z.strictObject({
  type: z.literal(TALK_KEY_TYPE),
  token: z.string().regex(/^[0-9a-f]{32}$/),
  phase: z.enum(["down", "up"]),
});

export interface AppFrameTalkKeys {
  token: string;
  parentOrigin: string;
}

export function createAppFrameTalkKeys(): AppFrameTalkKeys {
  const bytes = crypto.getRandomValues(new Uint8Array(TALK_KEY_TOKEN_BYTES));
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { token, parentOrigin: window.location.origin };
}

export function buildAppFrameTalkKeyScript({ token, parentOrigin }: AppFrameTalkKeys): string {
  const credentials = JSON.stringify({ type: TALK_KEY_TYPE, availabilityType: TALK_AVAILABILITY_TYPE, token, parentOrigin }).replaceAll("<", "\\u003c");
  return `
  (function(credentials) {
    // The shell inserts this script before app markup. Remove its source before app code runs.
    document.currentScript.remove();
    var parent = window.parent;
    var postToParent = parent.postMessage.bind(parent);
    var preventDefault = Function.prototype.call.bind(Event.prototype.preventDefault);
    var stopImmediatePropagation = Function.prototype.call.bind(Event.prototype.stopImmediatePropagation);
    function keyGetter(property) {
      return Function.prototype.call.bind(Object.getOwnPropertyDescriptor(KeyboardEvent.prototype, property).get);
    }
    // Capture native getters so app prototype changes cannot turn ordinary typing into a chord.
    var code = keyGetter("code");
    var key = keyGetter("key");
    var shift = keyGetter("shiftKey");
    var meta = keyGetter("metaKey");
    var ctrl = keyGetter("ctrlKey");
    var alt = keyGetter("altKey");
    var repeat = keyGetter("repeat");
    var held = false;
    var enabled = false;
    function postPhase(phase) {
      postToParent({ type: credentials.type, token: credentials.token, phase: phase }, credentials.parentOrigin);
    }
    function release() {
      if (!held) return;
      held = false;
      postPhase("up");
    }
    function consume(event) {
      preventDefault(event);
      stopImmediatePropagation(event);
    }
    window.addEventListener("message", function(event) {
      if (!event.isTrusted || event.source !== parent || event.origin !== credentials.parentOrigin) return;
      var update = event.data;
      if (!update || update.type !== credentials.availabilityType || typeof update.enabled !== "boolean") return;
      enabled = update.enabled;
      if (!enabled) release();
    }, true);
    window.addEventListener("keydown", function(event) {
      if (!enabled || !event.isTrusted || code(event) !== "Space" || !shift(event)
        || (!meta(event) && !ctrl(event)) || alt(event)) return;
      consume(event);
      if (held || repeat(event)) return;
      held = true;
      postPhase("down");
    }, true);
    window.addEventListener("keyup", function(event) {
      if (!event.isTrusted || !held) return;
      var released = key(event);
      if (code(event) !== "Space" && released !== "Meta" && released !== "Control" && released !== "Shift") return;
      consume(event);
      release();
    }, true);
    window.addEventListener("blur", function(event) { if (event.isTrusted) release(); });
    window.addEventListener("pagehide", function(event) { if (event.isTrusted) release(); });
  })(${credentials});
`;
}

type TalkKeyListener = (phase: z.infer<typeof TalkKeyMessageSchema>["phase"], source: HTMLIFrameElement) => void;
// ShellTalkLayer mounts one shortcut for the Web renderer.
let talkKeyListener: TalkKeyListener | undefined;

export function subscribeToAppFrameTalkKeys(listener: TalkKeyListener): () => void {
  talkKeyListener = listener;
  window.dispatchEvent(new Event(AVAILABILITY_CHANGED));
  return () => {
    if (talkKeyListener !== listener) return;
    talkKeyListener = undefined;
    window.dispatchEvent(new Event(AVAILABILITY_CHANGED));
  };
}

export function listenForAppFrameTalkKeys(frame: HTMLIFrameElement, token: string): (() => void) | undefined {
  const source = frame.contentWindow;
  if (!source) return;
  const onMessage = (event: MessageEvent) => {
    if (!talkKeyListener || event.source !== source || event.origin !== "null" || event.data?.type !== TALK_KEY_TYPE) return;
    const parsed = TalkKeyMessageSchema.safeParse(event.data);
    if (!parsed.success) return;
    // Both tokens have a fixed length. Compare every character before deciding.
    let difference = 0;
    for (let i = 0; i < token.length; i++) {
      difference |= token.charCodeAt(i) ^ parsed.data.token.charCodeAt(i);
    }
    if (difference === 0) talkKeyListener(parsed.data.phase, frame);
  };
  // Sandboxed srcdoc has an opaque origin. Availability carries no document credentials.
  const notifyAvailability = () => source.postMessage({ type: TALK_AVAILABILITY_TYPE, enabled: Boolean(talkKeyListener) }, "*");
  window.addEventListener("message", onMessage);
  window.addEventListener(AVAILABILITY_CHANGED, notifyAvailability);
  frame.addEventListener("load", notifyAvailability);
  notifyAvailability();
  return () => {
    window.removeEventListener("message", onMessage);
    window.removeEventListener(AVAILABILITY_CHANGED, notifyAvailability);
    frame.removeEventListener("load", notifyAvailability);
    // Removing or replacing a document can close its window before blur is delivered.
    talkKeyListener?.("up", frame);
  };
}
