import { randomUUID } from "node:crypto";
import type { LiveControlCapabilities, LiveControlServerFrame } from "@matrix-os/contracts/live-control";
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
  /** Pause before each command; the owner's action speed. */
  paceMs?(): number;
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
    return { status: "ready", screens: ["matrix_browser"] };
  }

  async function open(client: { send(frame: LiveControlServerFrame): void; voiceReplies?: boolean }): Promise<LiveControlSession | undefined> {
    const { broker, ownerId, connectModel } = options;
    if (capabilities().status !== "ready" || !broker || !ownerId || !connectModel) return undefined;
    const previous = current;
    current = undefined;
    // The old run must release the browser before the new one can claim it.
    await previous?.end("superseded");
    if (closed) return undefined;
    const sessionId = `lc${randomUUID().replaceAll("-", "")}`;
    let screen;
    try { screen = createBrowserScreen({ broker, ownerId, sessionId }); }
    catch (error: unknown) {
      if (!(error instanceof LiveScreenError)) console.warn("[live-control] browser screen unavailable", error instanceof Error ? error.name : "UnknownError");
      return undefined;
    }
    const session: LiveControlSession = createLiveControlSession({
      sessionId, screen, connectModel, send: client.send, voiceReplies: client.voiceReplies,
      apps: options.listApps, paceMs: options.paceMs ?? (() => 0),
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
