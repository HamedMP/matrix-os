import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { OWNER } from "./support.js";

interface Statement { sql: string; parameters: readonly unknown[] }

/** "row" for a new inbox row lock, "event" for the owner's event-sequence lock (spec LIV-6). */
function lockOrder(statements: readonly Statement[]): Array<"row" | "event"> {
  return statements.flatMap(({ sql: text, parameters }): Array<"row" | "event"> => {
    if (text.includes("pg_advisory_xact_lock")) return parameters.some((value) => typeof value === "string" && value.startsWith("matrix-agents-events:")) ? ["event"] : [];
    if (!text.includes('"agent_inbox_items"')) return [];
    if (/^insert into "agent_inbox_items"/i.test(text) || /\bfor update\b/i.test(text)) return ["row"];
    if (/^update "agent_inbox_items"/i.test(text) && !/^update "agent_inbox_items" set "last_seq" = \$1 where "id" = \$2/i.test(text)) return ["row"];
    return [];
  });
}

const DIGEST = "e".repeat(64);
const TAB = { workspaceId: "w1", tabId: "t1", incarnation: `ti_${"1".repeat(32)}`, title: "Claude Code" };
const registration = (requestId: string, holdMs?: number) => ({
  caller: { sessionName: `matrix-w-${"6".repeat(32)}`, paneId: "1" }, harness: "claude" as const, requestId,
  sessionGeneration: "sess-1", actionSummary: "Bash: git push", actionDigest: DIGEST, ...(holdMs ? { holdMs } : {}),
});

// Fault detected (round-2 R3 note on approvals-service paneResolved): resolving a pane's
// prompts appended an approval event (taking the event-sequence lock) and then locked more inbox
// rows, the inverted order that can deadlock against a concurrent dismiss.
describe("pane-resolved takes every inbox row lock before the event lock", () => {
  let services: AgentOrchestrationServices;
  let statements: Statement[];
  let clock: number;
  beforeEach(async () => {
    const instance = await createTestPGlite();
    statements = [];
    const db = new Kysely<AgentsDatabase>({
      dialect: instance.dialect,
      log: (event) => { if (event.level === "query") statements.push({ sql: event.query.sql, parameters: event.query.parameters }); },
    });
    clock = Date.parse("2026-12-08T09:00:00Z");
    services = await createAgentOrchestrationServices({ db, ownerId: OWNER, computerId: "main", now: () => new Date(clock), watchdogAutostart: false });
  });
  afterEach(async () => { await services.close(); });

  it("resolves a pending prompt and clears an expired one with rows first, events last", async () => {
    const expired = await services.approvals.register(OWNER, TAB, registration("pane-order-expired", 1_000));
    clock += 5_000;
    await services.approvals.sweep(OWNER);
    const pending = await services.approvals.register(OWNER, TAB, registration("pane-order-pending"));
    statements.length = 0;
    const count = await services.approvals.paneResolved(OWNER, TAB, "sess-1", [expired.requestId, pending.requestId]);
    expect(count).toBe(2);
    const order = lockOrder(statements);
    expect(order).toContain("row");
    expect(order).toContain("event");
    expect(order.lastIndexOf("row")).toBeLessThan(order.indexOf("event"));
  });
});
