import { randomUUID } from "node:crypto";
import { DEFAULT_LIVE_CONTROL_SETTINGS, LIVE_CONTROL_ACTION_PACE_MS, type LiveControlCapabilities, type LiveControlScreenKind, type LiveControlServerFrame, type LiveControlSettings } from "@matrix-os/contracts/live-control";
import { createClientScreen } from "./client-screen.js";
import { createCombinedScreen } from "./combined-screen.js";
import type { LiveScreen } from "./screen.js";
import type { SharedBrowserBroker } from "../shared-browser/broker.js";
import { createBrowserScreen } from "./browser-screen.js";
import type { LiveModelConnect } from "./live-model.js";
import { LiveScreenError } from "./screen.js";
import { createLiveControlSession, type LiveControlSession } from "./session.js";

export interface LiveControlRuntimeOptions {
  /** Installed-capability gate. The feature is off unless this is true. */
  enabled: boolean;
  ownerId?: string;
  broker?: SharedBrowserBroker;
  connectModel?: LiveModelConnect;
  listApps(): Promise<readonly string[]>;
  /** The owner's saved preferences. Without a store every session uses the defaults. */
  settings?: { load(): Promise<LiveControlSettings> };
}

/**
 * Owns Live Control for one computer: whether it is available, and the single
 * live session its owner may hold. Opening a new session ends the previous one.
 */
export function createLiveControlRuntime(options: LiveControlRuntimeOptions) {
  let current: LiveControlSession | undefined;
  let closed = false;

  function capabilities(): LiveControlCapabilities {
    if (!options.enabled || closed) return { status: "unavailable", reason: "disabled", screens: [] };
    if (!options.broker || !options.ownerId) return { status: "unavailable", reason: "no_browser", screens: [] };
    if (!options.connectModel) return { status: "unavailable", reason: "no_live_model", screens: [] };
    // The Mac screen is run by the owner's own client; every client can drive the Matrix Browser.
    return { status: "ready", screens: ["matrix_browser", "mac"] };
  }

  async function open(client: {
    send(frame: LiveControlServerFrame): void; voiceReplies?: boolean; screen?: LiveControlScreenKind;
    /** The client can also read and operate its own Matrix desktop. */
    desktop?: boolean;
    /** App names the client can open by name. */
    apps?: readonly string[];
  }): Promise<LiveControlSession | undefined> {
    const { broker, ownerId, connectModel } = options;
    const kind = client.screen ?? "matrix_browser";
    if (!capabilities().screens.includes(kind) || !broker || !ownerId || !connectModel) return undefined;
    const previous = current;
    current = undefined;
    // The old run must release the browser before the new one can claim it.
    await previous?.end("superseded");
    if (closed) return undefined;
    // Settings are read once per session; a change applies from the next one.
    const settings = await (options.settings?.load() ?? Promise.resolve(DEFAULT_LIVE_CONTROL_SETTINGS)).catch((error: unknown) => {
      console.warn("[live-control] settings unavailable; using defaults", error instanceof Error ? error.name : "UnknownError");
      return DEFAULT_LIVE_CONTROL_SETTINGS;
    });
    if (closed) return undefined;
    const sessionId = `lc${randomUUID().replaceAll("-", "")}`;
    let screen: LiveScreen;
    try {
      if (kind === "mac") screen = createClientScreen({ send: client.send });
      else {
        const page = createBrowserScreen({ broker, ownerId, sessionId });
        screen = client.desktop ? createCombinedScreen({ page, desktop: createClientScreen({ send: client.send }) }) : page;
      }
    }
    catch (error: unknown) {
      if (!(error instanceof LiveScreenError)) console.warn("[live-control] browser screen unavailable", error instanceof Error ? error.name : "UnknownError");
      return undefined;
    }
    const session: LiveControlSession = createLiveControlSession({
      sessionId, screen, connectModel, send: client.send, voiceReplies: client.voiceReplies ?? settings.voiceReplies,
      apps: options.listApps, ...(client.apps?.length ? { clientApps: client.apps } : {}), paceMs: () => LIVE_CONTROL_ACTION_PACE_MS[settings.actionSpeed],
      ...(settings.instructions.trim() ? { instructions: settings.instructions } : {}),
      onEnded: () => { if (current === session) current = undefined; },
    });
    current = session;
    return session;
  }

  return {
    capabilities,
    open,
    isOwner: (userId: string) => Boolean(options.ownerId) && userId === options.ownerId,
    async close() {
      closed = true;
      const session = current;
      current = undefined;
      await session?.end("shutdown");
    },
  };
}
export type LiveControlRuntime = ReturnType<typeof createLiveControlRuntime>;
