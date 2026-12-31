// Main-process side of Live Control's Mac screen (spec 2798). The renderer
// names an app the owner picked; this reads and acts on that app through the
// helper and answers with fixed codes. Requests and replies are checked against
// the shared contract, and only the main window's own page may call.
import { LIVE_CONTROL_LIMITS, type LiveControlCommand } from "@matrix-os/contracts/live-control";
import { LIVE_CONTROL_INVOKE } from "../../shared/live-control-ipc";
import { LiveControlHelperError, type LiveControlHelper } from "./helper-client";

type Failure = "screen_changed" | "unsupported" | "unavailable" | "needs_permission" | "refused";
/** What the helper says, as the code the gateway understands. Anything unknown is "unavailable". */
const HELPER_FAILURES: Record<string, Failure> = {
  stale: "screen_changed", disabled: "unsupported", unsupported: "unsupported", no_option: "unsupported", invalid: "unsupported",
  refused_chord: "refused", refused_app: "refused", secure_field: "refused", needs_accessibility: "needs_permission",
  no_app: "unavailable", no_window: "unavailable",
};
const ACCESSIBILITY_SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

interface IpcLike { handle(channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>): void }

function failure(error: unknown): { ok: false; code: Failure } {
  if (!(error instanceof LiveControlHelperError)) console.warn("[live-control] mac screen failed", error instanceof Error ? error.name : "UnknownError");
  return { ok: false, code: "unavailable" };
}
const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function helperAction(command: LiveControlCommand, element: number | undefined): Record<string, unknown> | null {
  switch (command.kind) {
    case "click": return element === undefined ? null : { action: "click", element };
    case "type": return { action: "type", text: command.text, ...(element === undefined ? {} : { element }) };
    case "select": return element === undefined ? null : { action: "select", element, option: command.option };
    case "press": return { action: "press", key: command.keys[command.keys.length - 1], modifiers: command.keys.slice(0, -1) };
    case "scroll": return { action: "scroll", direction: command.direction, steps: command.steps };
    default: return null;
  }
}

export function registerLiveControlMacIpc(ipc: IpcLike, options: {
  /** Null where the helper does not exist: not macOS, or a build without it. */
  helper: LiveControlHelper | null;
  isTrustedSender(event: unknown): boolean;
  openExternal(url: string): Promise<void>;
}) {
  const { helper } = options;
  function handle<C extends keyof typeof LIVE_CONTROL_INVOKE>(channel: C, run: (request: ReturnType<(typeof LIVE_CONTROL_INVOKE)[C]["request"]["parse"]>) => Promise<unknown>) {
    ipc.handle(channel, async (event, payload) => {
      if (!options.isTrustedSender(event)) throw new Error("Invalid request");
      const request = LIVE_CONTROL_INVOKE[channel].request.parse(payload) as never;
      return LIVE_CONTROL_INVOKE[channel].response.parse(await run(request));
    });
  }

  handle("live-control:mac-status", async () => {
    if (!helper) return { supported: false, accessibility: false };
    try { return { supported: true, accessibility: (await helper.request({ op: "status" })).accessibility === true }; }
    catch (error: unknown) { failure(error); return { supported: false, accessibility: false }; }
  });

  handle("live-control:mac-apps", async () => {
    if (!helper) return { apps: [] };
    try {
      const reply = await helper.request({ op: "apps" });
      const apps = (Array.isArray(reply.apps) ? reply.apps : []).flatMap((entry: unknown) => {
        const app = entry as { pid?: unknown; name?: unknown; refused?: unknown } | null;
        const name = text(app?.name, 120);
        return app && Number.isSafeInteger(app.pid) && (app.pid as number) > 0 && name && app.refused !== true ? [{ id: app.pid as number, name }] : [];
      });
      return { apps: apps.slice(0, 60) };
    } catch (error: unknown) { failure(error); return { apps: [] }; }
  });

  handle("live-control:mac-observe", async ({ appId }) => {
    if (!helper) return { ok: false, code: "unavailable" };
    try {
      const reply = await helper.request({ op: "observe", pid: appId });
      if (reply.ok !== true) return { ok: false, code: HELPER_FAILURES[String(reply.error)] ?? "unavailable" };
      const elements = (Array.isArray(reply.elements) ? reply.elements : []).slice(0, LIVE_CONTROL_LIMITS.elementsMax).flatMap((entry: unknown, index: number) => {
        const item = entry as { index?: unknown; role?: unknown; name?: unknown; state?: unknown } | null;
        // The helper's positions line up with the list, so one that does not is dropped with everything after it.
        if (!item || item.index !== index || typeof item.role !== "string") return [];
        const state = typeof item.state === "string" && /^(?:checked|unchecked|disabled)(?: disabled)?$/.test(item.state) ? item.state : undefined;
        return [{ index, role: item.role.slice(0, 40), name: text(item.name, LIVE_CONTROL_LIMITS.labelMax), ...(state ? { state } : {}) }];
      });
      const title = [text(reply.app, 80), text(reply.title, 90)].filter(Boolean).join(": ");
      return { ok: true, reading: { id: text(reply.reading, 64), ...(title ? { title } : {}), elements } };
    } catch (error: unknown) { return failure(error); }
  });

  handle("live-control:mac-execute", async ({ appId, readingId, command, element }) => {
    if (!helper) return { ok: false, code: "unavailable" };
    const action = helperAction(command, element?.index);
    if (!action) return { ok: false, code: "unsupported" };
    try {
      const reply = await helper.request({ op: "act", pid: appId, reading: readingId, ...action }, 6000);
      return reply.ok === true ? { ok: true } : { ok: false, code: HELPER_FAILURES[String(reply.error)] ?? "unavailable" };
    } catch (error: unknown) {
      // A command whose answer was lost may have run. The gateway never replays it.
      return failure(error);
    }
  });

  handle("live-control:mac-open-settings", async () => {
    await options.openExternal(ACCESSIBILITY_SETTINGS_URL);
    return { ok: true };
  });

  return { dispose() { helper?.dispose(); } };
}
