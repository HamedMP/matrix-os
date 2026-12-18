import type { Kysely } from "kysely";
import type { PushAdapter } from "../channels/push.js";
import type { CodingAgentThreadStore } from "../coding-agents/thread-store.js";
import type { NotificationPreferenceStore } from "../notifications/preferences-store.js";
import type { NotificationDatabase } from "../notifications/schema.js";
import { createNotificationRouter } from "../notifications/router.js";
import type { NotificationPresenceRegistry } from "../notifications/presence-registry.js";
import { resolveNotificationTransportSelection } from "../notifications/relay-client.js";
import { createNotificationTransport } from "../notifications/relay-transport.js";

export function initializeCanonicalNotifications(options: {
  db: Kysely<NotificationDatabase> | null; push: PushAdapter; preferences: NotificationPreferenceStore;
  threads?: CodingAgentThreadStore; presence?: NotificationPresenceRegistry;
}) {
  // Spec 652 C4: a relay selected without its platform config fails startup, never a later send.
  const selection = resolveNotificationTransportSelection(process.env);
  const ownerId = process.env.MATRIX_USER_ID || process.env.MATRIX_CLERK_USER_ID;
  // Unconfigured local runtimes keep the legacy path. Customer/preview hosts always name their owner and handle.
  if (!options.db || !ownerId || !process.env.MATRIX_HANDLE) return undefined;
  const router = createNotificationRouter({ db: options.db, ownerId,
    threads: options.threads, presence: options.presence,
    preferences: () => options.preferences.load({ userId: ownerId, source: "configured-container" }),
    transport: createNotificationTransport({ selection, db: options.db, ownerId, push: options.push }),
    enabled: () => process.env.MATRIX_NOTIFICATIONS_ROUTER !== "off",
  });
  console.info(`[notifications] Phone transport: ${selection.kind}`);
  router.start();
  return router;
}
