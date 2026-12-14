import type { Kysely } from "kysely";
import type { PushAdapter } from "../channels/push.js";
import type { CodingAgentThreadStore } from "../coding-agents/thread-store.js";
import type { NotificationPreferenceStore } from "../notifications/preferences-store.js";
import type { NotificationDatabase } from "../notifications/schema.js";
import { createNotificationRouter } from "../notifications/router.js";
import type { NotificationPresenceRegistry } from "../notifications/presence-registry.js";
import { createExpoNotificationTransport } from "../notifications/expo-transport.js";

export function initializeCanonicalNotifications(options: {
  db: Kysely<NotificationDatabase> | null; push: PushAdapter; preferences: NotificationPreferenceStore;
  threads?: CodingAgentThreadStore; presence?: NotificationPresenceRegistry;
}) {
  const ownerId = process.env.MATRIX_USER_ID || process.env.MATRIX_CLERK_USER_ID;
  // Unconfigured local runtimes keep the legacy path. Customer/preview hosts always name their owner and handle.
  if (!options.db || !ownerId || !process.env.MATRIX_HANDLE) return undefined;
  const router = createNotificationRouter({ db: options.db, ownerId,
    threads: options.threads, presence: options.presence,
    preferences: () => options.preferences.load({ userId: ownerId, source: "configured-container" }),
    transport: createExpoNotificationTransport({ db: options.db, ownerId, push: options.push }),
    enabled: () => process.env.MATRIX_NOTIFICATIONS_ROUTER !== "off",
  });
  router.start();
  return router;
}
