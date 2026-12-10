import type { Kysely } from "kysely";
import type { TerminalEventHub } from "../terminal-agent/events.js";
import { bootstrapAgentsDatabase, type AgentsDatabase } from "./database.js";
import { createInboxService, type InboxService } from "./inbox-service.js";
import { createAgentsStreamHub, type AgentsStreamHub } from "./stream-hub.js";
import { createTerminalStatusInboxSource } from "./sources/terminal-status.js";
import type { GatewayInboxSource } from "./sources/types.js";

const MAINTENANCE_MS = 60 * 60_000;

export interface AgentOrchestrationServices {
  ownerId: string;
  computerId: string | null;
  inbox: InboxService;
  stream: AgentsStreamHub;
  close(): Promise<void>;
}

/**
 * Builds WS-4 services over the owner database (spec 2782 Integration wiring):
 * bootstraps the schema, starts the inbox sources and the maintenance sweep.
 * `close()` drains stream subscribers first, then stops sources and timers; it
 * never destroys the shared owner database.
 */
export async function createAgentOrchestrationServices(options: {
  db: Kysely<AgentsDatabase>;
  ownerId: string;
  computerId: string | null;
  terminalEvents?: TerminalEventHub;
  /** Extra sources injected at startup (never imported). */
  inboxSources?: ReadonlyArray<(deps: { inbox: InboxService; ownerId: string }) => GatewayInboxSource>;
  now?: () => Date;
}): Promise<AgentOrchestrationServices> {
  const { db, ownerId } = options;
  await bootstrapAgentsDatabase(db);
  const stream = createAgentsStreamHub({ db, ...(options.now ? { now: () => options.now!().getTime() } : {}) });
  const inbox = createInboxService({ db, ...(options.now ? { now: options.now } : {}), onChange: (change) => stream.notify(change.ownerId) });
  const sources: GatewayInboxSource[] = [];
  if (options.terminalEvents) {
    sources.push(createTerminalStatusInboxSource({ hub: options.terminalEvents, inbox, ownerId, computerId: options.computerId }));
  }
  for (const factory of options.inboxSources ?? []) sources.push(factory({ inbox, ownerId }));
  for (const source of sources) source.start();

  const maintenance = setInterval(() => {
    void Promise.all([inbox.sweep(), stream.sweepEvents()]).catch((error: unknown) => {
      console.warn("[agents] maintenance sweep failed:", error instanceof Error ? error.name : "unknown_error");
    });
  }, MAINTENANCE_MS);
  maintenance.unref?.();

  let closed = false;
  return {
    ownerId,
    computerId: options.computerId,
    inbox,
    stream,
    async close() {
      if (closed) return;
      closed = true;
      stream.shutdown();
      clearInterval(maintenance);
      await Promise.all(sources.map((source) => source.close()));
      await stream.settled(ownerId);
    },
  };
}
