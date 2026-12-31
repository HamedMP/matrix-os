import type { createNodeWebSocket } from "@hono/node-ws";
import type { Context, MiddlewareHandler } from "hono";
import {
  MAX_NOTIFICATION_FRAME_BYTES, NotificationClientFrameSchema,
  type NotificationClientFrame,
} from "@matrix-os/contracts/notifications";
import type { NotificationDeviceStore } from "./device-store.js";
import { MAX_NOTIFICATION_SOCKETS, type NotificationPresenceRegistry } from "./presence-registry.js";

export type UpgradeNotificationWebSocket = ReturnType<typeof createNodeWebSocket>["upgradeWebSocket"];
const HELLO_TIMEOUT_MS = 5_000;
const MAX_FRAMES_PER_SECOND = 10;
const MAX_BUFFERED_BYTES = 64 * 1024;

function parseFrame(data: unknown): NotificationClientFrame | undefined {
  if (typeof data !== "string" || Buffer.byteLength(data) > MAX_NOTIFICATION_FRAME_BYTES) return undefined;
  try {
    return NotificationClientFrameSchema.safeParse(JSON.parse(data)).data;
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

export function createNotificationSocketHandler(options: {
  upgrade: UpgradeNotificationWebSocket;
  registry: NotificationPresenceRegistry;
  devices: NotificationDeviceStore;
  warn(context: string, error: unknown): void;
}): MiddlewareHandler {
  const { upgrade: upgradeWebSocket, registry, devices, warn } = options;
  // A replaced socket can have a DB write in progress. Cap queued DB work independently.
  let activeRegistrations = 0;

  return upgradeWebSocket((_c: Context) => {
    let connectionId: symbol | undefined;
    let phase: "hello" | "registering" | "ready" | "closed" = "hello";
    let helloDeadline: ReturnType<typeof setTimeout> | undefined;
    const recent: number[] = [];

    function clearDeadline(): void {
      if (helloDeadline) clearTimeout(helloDeadline);
      helloDeadline = undefined;
    }

    function cleanup(): void {
      phase = "closed";
      clearDeadline();
      if (connectionId !== undefined) registry.drop(connectionId);
    }

    async function handleHello(id: symbol, frame: Extract<NotificationClientFrame, { type: "hello" }>): Promise<void> {
      if (activeRegistrations >= MAX_NOTIFICATION_SOCKETS) {
        registry.disconnect(id, 1013, "Registration busy");
        return;
      }
      activeRegistrations += 1;
      try {
        const registration = await devices.register(frame);
        if (!registration) {
          registry.disconnect(id, 1008, "Device unavailable");
          return;
        }
        for (const evicted of registration.evicted) registry.evictDevice(evicted.device_id, evicted.last_seen_at);
        if (phase !== "registering" || !registry.activate(id, registration.device)) return;
        clearDeadline();
        phase = "ready";
      } catch (error: unknown) {
        warn("Notification device registration failed", error);
        registry.disconnect(id, 1011, "Registration unavailable");
      } finally {
        activeRegistrations -= 1;
      }
    }

    return {
      onOpen(_event, ws) {
        connectionId = registry.accept({
          send(text) {
            if (ws.readyState !== 1 || (ws.raw?.bufferedAmount ?? 0) > MAX_BUFFERED_BYTES) {
              throw new Error("Notification socket unavailable");
            }
            ws.send(text);
          },
          close(code, reason) {
            cleanup();
            ws.close(code, reason);
          },
        });
        if (connectionId === undefined) {
          ws.close(1001, "Gateway closing");
          return;
        }
        const id = connectionId;
        helloDeadline = setTimeout(() => registry.disconnect(id, 1008, "Hello required"), HELLO_TIMEOUT_MS);
        helloDeadline.unref?.();
      },
      onMessage(event) {
        const id = connectionId;
        if (id === undefined || phase === "closed") return;
        const now = performance.now();
        while (recent.length && recent[0]! <= now - 1_000) recent.shift();
        if (recent.length >= MAX_FRAMES_PER_SECOND) {
          registry.disconnect(id, 1008, "Frame rate exceeded");
          return;
        }
        recent.push(now);
        const frame = parseFrame(event.data);
        if (frame?.type === "hello" && phase === "hello" && registry.beginHello(id, frame.deviceId)) {
          phase = "registering";
          void handleHello(id, frame);
        } else if (frame && frame.type !== "hello" && phase === "ready") {
          registry.receive(id, frame);
        } else {
          registry.disconnect(id, 1008, "Invalid notification frame");
        }
      },
      onClose: cleanup,
      onError(event) {
        if (connectionId !== undefined && phase !== "closed") {
          warn("Notification socket failed", event);
          registry.disconnect(connectionId, 1011, "Connection unavailable");
        }
      },
    };
  });
}
