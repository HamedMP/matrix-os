import { Kysely } from "kysely";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import type { AgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createApprovalsService } from "../../../packages/gateway/src/agents/approvals-service.js";
import { createApprovalDecisionPort } from "../../../packages/gateway/src/agents/approvals/decision-port.js";
import { createInboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import type { MiddlewareHandler } from "hono";
import { isLocalTerminalAgentRoute, markVerifiedLocalTerminal } from "../../../packages/gateway/src/terminal-agent/local-token.js";

/** Route fixtures below the auth middleware model only the hook requests as verified local traffic. */
export const withVerifiedApprovalHooks: MiddlewareHandler = async (c, next) => {
  if (isLocalTerminalAgentRoute(c.req.method, c.req.path)) markVerifiedLocalTerminal(c);
  await next();
};

/** A fresh, real (PGlite) owner database for one test. */
export async function createAgentsTestDb(): Promise<{ db: Kysely<AgentsDatabase>; close(): Promise<void> }> {
  const instance = await createTestPGlite();
  const db = new Kysely<AgentsDatabase>({ dialect: instance.dialect });
  return {
    db,
    async close() {
      await db.destroy();
    },
  };
}

export const OWNER = "owner_agents";

export function createTestApprovalDecisions(db: Kysely<AgentsDatabase>) {
  const approvals = createApprovalsService({ db, inbox: createInboxService({ db }), computerId: "primary" });
  return { decisions: createApprovalDecisionPort(approvals, OWNER), close: () => approvals.close() };
}

export function terminalItem(ref: string, overrides: Record<string, unknown> = {}) {
  const [workspaceId, tabId] = ref.split(":");
  return {
    source: "terminal",
    sourceRef: ref,
    kind: "question" as const,
    title: `agent ${ref}`,
    preview: "wants to push",
    target: { kind: "terminal" as const, workspaceId: workspaceId!, tabId: tabId! },
    ...overrides,
  };
}
