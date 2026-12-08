import fc from "fast-check";
import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { APPROVAL_HOOK_LEASE_MS, type ApprovalDecision, type ApprovalState } from "@matrix-os/contracts/agents-orchestration";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createInboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createApprovalsService } from "../../../packages/gateway/src/agents/approvals-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

/**
 * Model-based test of the real approvals service against the TLA+ model
 * (specs/2782-agents-orchestration/models/ApprovalLifecycle.tla): random
 * interleavings of reads, decisions from three surfaces, replays, the hold
 * passing, the hook's lease lapsing and being renewed by a poll, the pane
 * answering, the bridge applying and the sweep. After every
 * step the service must agree with the model and keep its invariants.
 */
const SURFACES = ["studio", "phone", "channel"] as const;
type Surface = (typeof SURFACES)[number];
type Command =
  | { kind: "read"; surface: Surface }
  | { kind: "decide"; surface: Surface; decision: ApprovalDecision }
  | { kind: "replay"; surface: Surface }
  | { kind: "holdPasses" }
  | { kind: "leaseLapses" }
  | { kind: "pane" }
  | { kind: "bridge" }
  | { kind: "sweep" }
  | { kind: "decidedExpires" };

const command: fc.Arbitrary<Command> = fc.oneof(
  fc.record({ kind: fc.constant("read" as const), surface: fc.constantFrom(...SURFACES) }),
  fc.record({ kind: fc.constant("decide" as const), surface: fc.constantFrom(...SURFACES), decision: fc.constantFrom<ApprovalDecision>("allow_once", "allow_session", "deny") }),
  fc.record({ kind: fc.constant("replay" as const), surface: fc.constantFrom(...SURFACES) }),
  fc.constant({ kind: "holdPasses" as const }),
  fc.constant({ kind: "leaseLapses" as const }),
  fc.constant({ kind: "pane" as const }),
  fc.constant({ kind: "bridge" as const }),
  fc.constant({ kind: "sweep" as const }),
  fc.constant({ kind: "decidedExpires" as const }),
);

const TERMINAL: ReadonlySet<ApprovalState> = new Set(["applied", "resolved_elsewhere", "stale", "expired"]);
const DIGEST = "d".repeat(64);
const TAB = { workspaceId: "w1", tabId: "t1" };

describe("approvals service matches the TLA+ approval lifecycle", () => {
  it("keeps the model's invariants over random interleavings", async () => {
    await fc.assert(fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 14 }), async (commands) => {
      const fixture = await createAgentsTestDb();
      try {
        await bootstrapAgentsDatabase(fixture.db);
        let clock = Date.now();
        const now = () => new Date(clock);
        const service = createApprovalsService({ db: fixture.db, inbox: createInboxService({ db: fixture.db, now }), computerId: "main", now });
        const approval = await service.register(OWNER, { ...TAB, title: "Claude Code" }, {
          caller: { sessionName: `matrix-w-${"3".repeat(32)}`, paneId: "1" }, harness: "claude", requestId: "model",
          sessionGeneration: "g", actionSummary: "Bash: rm -rf build", actionDigest: DIGEST, holdMs: 60_000,
        });
        // Model state.
        let state: ApprovalState = "pending";
        let wins = 0;
        let applies = 0;
        let winner: Surface | null = null;
        const base = new Map<Surface, number>();
        let bridgeRevision = 0;
        // The hold and the hook lease are deadlines on the model's clock; a poll renews the lease.
        const holdUntil = clock + 60_000;
        let leaseUntil = clock + APPROVAL_HOOK_LEASE_MS;
        const holdPassed = () => clock >= holdUntil;
        const due = () => holdPassed() || clock >= leaseUntil;
        for (const step of commands) {
          const current = await service.get(OWNER, approval.id);
          if (TERMINAL.has(state)) expect(current.state).toBe(state);
          switch (step.kind) {
            case "read":
              base.set(step.surface, current.revision);
              break;
            case "decide": {
              const seen = base.get(step.surface);
              if (seen === undefined) break;
              const request = { decision: step.decision, actionDigest: DIGEST, sessionGeneration: "g", revision: seen, clientRequestId: `client-${step.surface}`, device: step.surface };
              const shouldWin = state === "pending" && seen === current.revision && !due();
              if (state === "pending" && due()) {
                // The decision write uses the database clock, so reflect elapsed model
                // time on the persisted deadline as well as in the application clock.
                await fixture.db.updateTable("agent_approvals")
                  .set({ hook_lease_until: sql<Date>`clock_timestamp() - interval '1 second'` })
                  .where("id", "=", approval.id).execute();
              }
              const result = await service.decide(OWNER, approval.id, request, { kind: "human", via: "studio", device: step.surface }).then(
                (value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
              if (shouldWin) {
                expect(result.ok).toBe(true);
                if (result.ok) expect(result.value.replayed).toBe(false);
                state = "decided"; wins += 1; winner = step.surface;
              } else if (winner === step.surface) {
                // Same clientRequestId again: the stored result, no write.
                expect(result.ok && result.value.replayed).toBe(true);
              } else {
                expect(result.ok).toBe(false);
                if (!result.ok) expect(result.error).toMatchObject({ code: "stale_approval" });
                // Refused because the hold passed or the hook stopped waiting: the card says so at once.
                if (state === "pending" && due()) state = "expired";
              }
              break;
            }
            case "replay":
              if (winner === step.surface) {
                const replay = await service.decide(OWNER, approval.id, { decision: "allow_once", actionDigest: DIGEST, sessionGeneration: "g", revision: 1, clientRequestId: `client-${step.surface}`, device: step.surface }, { kind: "human", via: "studio", device: step.surface });
                expect(replay.replayed).toBe(true);
              }
              break;
            case "holdPasses":
              if (!holdPassed()) clock += 61_000;
              break;
            case "leaseLapses":
              // No poll for longer than the lease (the hook is gone, or only slow).
              clock += APPROVAL_HOOK_LEASE_MS + 1_000;
              break;
            case "pane":
              await service.paneResolved(OWNER, TAB, "g", [approval.requestId]);
              if (state === "pending") state = "resolved_elsewhere";
              break;
            case "bridge": {
              const answer = await service.await(OWNER, approval.id, { ...TAB, requestId: "model" }, 0);
              if (state === "pending" && holdPassed()) state = "expired";
              // A poll within the hold is the hook's proof of life, even after its lease lapsed.
              else if (state === "pending") leaseUntil = clock + APPROVAL_HOOK_LEASE_MS;
              if (answer.state === "decided" && answer.decision) {
                bridgeRevision = answer.revision;
                await service.applied(OWNER, approval.id, { ...TAB, requestId: "model" }, bridgeRevision);
                state = "applied"; applies += 1;
              }
              break;
            }
            case "sweep":
              await service.sweep(OWNER);
              if (state === "pending" && due()) state = "expired";
              break;
            case "decidedExpires":
              clock += 31 * 60_000;
              await service.sweep(OWNER);
              if (state === "decided") state = "stale";
              if (state === "pending") state = "expired";
              break;
            default: {
              const exhaustive: never = step;
              throw new Error(String(exhaustive));
            }
          }
          const after = await service.get(OWNER, approval.id);
          // The service agrees with the model, and the model's invariants hold on the real row.
          expect(after.state).toBe(state);
          expect(wins).toBeLessThanOrEqual(1);
          expect(applies).toBeLessThanOrEqual(1);
          expect(after.decision !== null).toBe(after.state === "decided" || after.state === "applied" || (after.state === "stale" && wins === 1));
          if (applies === 1) expect(wins).toBe(1);
        }
        service.close();
      } finally {
        await fixture.close();
      }
    }), { numRuns: 40 });
  }, 240_000);
});
