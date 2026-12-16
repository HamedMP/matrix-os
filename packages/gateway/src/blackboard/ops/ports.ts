/**
 * Builds the backing modules of the blackboard's App OS operations from the
 * gateway's running services (spec 2797 → Integration wiring). `server.ts`
 * calls this once; anything missing (no owner database, no Chat runtime)
 * leaves its operations answering `unavailable`.
 */
import type { Kysely } from "kysely";
import { createAppGalleryService } from "../../app-gallery/service.js";
import type { CanonicalChatRouteService } from "../../chat/routes.js";
import type { NotificationDatabase } from "../../notifications/schema.js";
import type { BlackboardOpsDeps } from "./index.js";
import { appsFromHome } from "./apps.js";
import type { AgentEventsPort, AgentsPort } from "./agents.js";
import type { ChatOutboxPort } from "./chats.js";
import type { DbPort } from "./db.js";
import { filesFromHome } from "./files.js";
import type { MemoryPort } from "./memory.js";
import { notificationsFromDb } from "./notifications.js";
import { projectsFromHome } from "./projects.js";
import type { RoutinesPort } from "./routines.js";
import { appPermissionsFromHome } from "./store.js";
import type { UsagePort } from "./usage.js";

export interface BlackboardOpsSources {
  homePath: string;
  /** The machine owner, whose notifications the notification operations read. */
  runtimeOwnerId?: string;
  chatService?: CanonicalChatRouteService | null;
  chatOutbox?: ChatOutboxPort | null;
  agents?: AgentsPort | null;
  agentEvents?: AgentEventsPort | null;
  notificationDb?: Kysely<any> | null;
  usage?: UsagePort | null;
  routines?: RoutinesPort | null;
  memory?: MemoryPort | null;
  db?: DbPort | null;
}

export function blackboardOpsPorts(sources: BlackboardOpsSources): Omit<BlackboardOpsDeps, "permissions" | "views" | "machineOwners" | "log"> {
  const { homePath, chatService, chatOutbox } = sources;
  const present = <T>(value: T | null | undefined): value is T => value !== null && value !== undefined;
  return {
    apps: appsFromHome(homePath),
    projects: projectsFromHome(homePath),
    files: filesFromHome(homePath),
    store: createAppGalleryService({ homePath }),
    appPermissions: appPermissionsFromHome(homePath),
    ...(chatService ? { chats: {
      list: (...args) => chatService.list(...args),
      getDetail: (...args) => chatService.getDetail(...args),
      admitTurn: (...args) => chatService.admitTurn(...args),
      submitApproval: (...args) => chatService.submitApproval(...args),
      ...(chatOutbox ? { registerOutboxSink: (sink) => chatOutbox.registerOutboxSink(sink) } : {}),
    } satisfies NonNullable<BlackboardOpsDeps["chats"]> } : {}),
    ...(present(sources.agents) ? { agents: sources.agents } : {}),
    ...(present(sources.agentEvents) ? { agentEvents: sources.agentEvents } : {}),
    ...(sources.notificationDb && sources.runtimeOwnerId
      ? { notifications: notificationsFromDb(sources.notificationDb as Kysely<NotificationDatabase>, sources.runtimeOwnerId) } : {}),
    ...(present(sources.usage) ? { usage: sources.usage } : {}),
    ...(present(sources.routines) ? { routines: sources.routines } : {}),
    ...(present(sources.memory) ? { memory: sources.memory } : {}),
    ...(present(sources.db) ? { db: sources.db } : {}),
  };
}
