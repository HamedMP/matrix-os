import type {
  CanonicalChatModelSelection, CanonicalChatTurnAdmissionResponse, CanonicalCreateChatTurnRequest, CanonicalProviderInstanceDescriptor,
} from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import type { AutomaticSwitchExecutor, AutomaticSwitchRequest } from "../ai-accounts/switch-events.js";
import type { RequestPrincipal } from "../request-principal.js";
import {
  ACCOUNT_SWITCH_CONTINUATION, accountSwitchPrincipal, type AccountSwitchContinuationGrant,
} from "./account-switch-continuation.js";
import { chatSessionRef, readChatSwitchSourceRun, uuidV5, type ChatSwitchSourceRun } from "./account-switch-run.js";
import type { ChatDatabase } from "./database.js";
import { ChatNotFoundError } from "./errors.js";
import {
  ChatForkGoogleContextError, ChatForkRequestMismatchError, ChatForkTargetError, ChatForkTooLargeError, type ChatForkRepository,
} from "./fork-repository.js";
import { buildHandoffSummary, CONTINUATION_INSTRUCTION, readHandoffSource } from "./handoff-summary.js";
import { CanonicalChatOrchestrationError } from "./orchestration-input.js";
import type { ChatProviderCatalogService } from "./provider-catalog.js";
import type { ChatOwner } from "./records.js";
import { driversForPoolHarness, poolHarnessForDriver, type ChatRunAccountProof } from "./run-account-proof.js";
import type { CanonicalTurnProvenance } from "./turn-admission.js";
import { planClaudeProfileSwitch } from "./account-switch-claude-profile.js";
import type { ClaudeProfileConsumer } from "./claude-profile-launch.js";

export interface ChatAccountSwitchExecutorDeps {
  db: Kysely<ChatDatabase>;
  fork: Pick<ChatForkRepository, "fork">;
  admitTurn(principal: RequestPrincipal, owner: ChatOwner, chatId: string, input: CanonicalCreateChatTurnRequest,
    provenance: CanonicalTurnProvenance): Promise<CanonicalChatTurnAdmissionResponse>;
  catalog: Pick<ChatProviderCatalogService, "getCatalog">;
  accounts: ChatRunAccountProof;
  /** This gateway's slot: a continuation runs on the same computer as its source. */
  runtimeSlot: string;
  /** Per-account Claude profiles (ENG-771); absent keeps today's refusal for a Claude -> Claude switch. */
  claudeProfiles?: ClaudeProfileConsumer | null;
}

/** Idempotency keys derived from the switch event: one fork and one turn per event, on every retry. */
export function continuationRequestIds(eventId: string): { fork: string; turn: string } {
  return { fork: `req_${uuidV5("fork", eventId)}`, turn: `req_${uuidV5("turn", eventId)}` };
}

type Plan = { ok: true; selection: CanonicalChatModelSelection; source: ChatSwitchSourceRun; claudeProfileGeneration?: number }
  | { ok: false; reason: string };

const refuse = (reason: string): Plan => ({ ok: false, reason });

function chooseModel(instance: CanonicalProviderInstanceDescriptor, request: AutomaticSwitchRequest, source: ChatSwitchSourceRun): string | null {
  const available = instance.models.filter((model) => model.availability === "available").map((model) => model.id);
  if (request.mode === "switch") {
    // Same model, exactly: the pool's copy is bounded, so it must equal the run's full model id.
    return request.model === source.selection.model && available.includes(request.model) ? request.model : null;
  }
  const preferred = instance.defaultSelection?.model;
  return preferred && available.includes(preferred) ? preferred : available[0] ?? null;
}

const FORK_REFUSALS = [ChatNotFoundError, ChatForkTargetError, ChatForkTooLargeError, ChatForkGoogleContextError, ChatForkRequestMismatchError];

/**
 * The 5.5 Chat executor for one limited run (contract with WS-15, 2026-12-10). Returns true
 * only with a concrete new run receipt; false on a definite refusal (nothing durable created
 * except, at most, a fork Chat); throws when the launch outcome is unknown.
 */
export function createChatAccountSwitchExecutor(deps: ChatAccountSwitchExecutorDeps, owner: ChatOwner,
  origin: Pick<ChatSwitchSourceRun, "chatId" | "runId">): AutomaticSwitchExecutor {
  const sessionRef = chatSessionRef(origin.chatId, origin.runId);
  const principal = accountSwitchPrincipal(owner);

  async function plan(request: AutomaticSwitchRequest): Promise<Plan> {
    if (owner.type !== "personal" || request.sessionRef !== sessionRef) return refuse("origin_mismatch");
    const source = await readChatSwitchSourceRun(deps.db, owner, origin.chatId, origin.runId);
    if (!source || source.status !== "failed" || !source.accountRef) return refuse("source_unverified");
    if (source.runtimeSlot !== deps.runtimeSlot) return refuse("computer_mismatch");
    if (poolHarnessForDriver(source.driverKind) !== request.fromHarness) return refuse("harness_mismatch");
    if (request.accountRef === source.accountRef) return refuse("same_account");
    if (deps.claudeProfiles && request.fromHarness === "claude" && request.targetHarness === "claude") {
      const profile = await planClaudeProfileSwitch(deps.claudeProfiles, request, source, await deps.catalog.getCatalog(principal));
      return profile.ok ? { ...profile, source } : profile;
    }
    if (request.accountKind === "team_seat") return refuse("team_seat_unverifiable");
    const accounts = await deps.accounts.read();
    if (accounts.kindOf(request.accountRef) !== request.accountKind) return refuse("account_kind_mismatch");
    const drivers = driversForPoolHarness(request.targetHarness);
    const catalog = await deps.catalog.getCatalog(principal);
    const proving = catalog.instances.filter((instance) => drivers.includes(instance.driverKind)
      && instance.availability === "available" && accounts.accountFor(instance) === request.accountRef);
    if (proving.length !== 1) return refuse(proving.length === 0 ? "no_proving_instance" : "ambiguous_instance");
    const destination = proving[0]!;
    // Members that differ only by the selected account share one instance: no per-run account override exists.
    if (destination.id === source.instanceId) return refuse("shared_instance");
    const model = chooseModel(destination, request, source);
    if (!model) return refuse("model_unavailable");
    if (!destination.supports.interactionModes.includes(source.interactionMode)
      || !destination.supports.permissionModes.includes(source.permissionMode)) return refuse("modes_unsupported");
    const options = destination.defaultSelection?.options;
    return { ok: true, source, selection: { instanceId: destination.id, model, ...(options?.length ? { options } : {}) } };
  }

  async function latestTurnMessage(source: ChatSwitchSourceRun): Promise<string | undefined> {
    const row = await deps.db.selectFrom("chat_messages").select("id")
      .where("chat_id", "=", source.chatId).where("turn_id", "=", source.turnId).where("state", "=", "committed")
      .orderBy("seq", "desc").limit(1).executeTakeFirst();
    return row?.id;
  }

  async function durableTurn(forkChatId: string, clientRequestId: string): Promise<string | null> {
    const row = await deps.db.selectFrom("chat_turns").innerJoin("chats", "chats.id", "chat_turns.chat_id")
      .innerJoin("chat_runs", "chat_runs.turn_id", "chat_turns.id")
      .select("chat_runs.id").where("chats.owner_type", "=", owner.type).where("chats.owner_id", "=", owner.ownerId)
      .where("chat_turns.chat_id", "=", forkChatId).where("chat_turns.client_request_id", "=", clientRequestId)
      .executeTakeFirst();
    return row?.id ?? null;
  }

  const execute = async (request: AutomaticSwitchRequest): Promise<boolean> => {
    // Planning writes nothing: an unreadable catalog or store is a definite refusal, not an unknown launch.
    const planned = await plan(request).catch((error: unknown) => {
      console.warn("[chat/account-switch] Continuation plan unavailable", error instanceof Error ? error.name : "UnknownError");
      return refuse("plan_unavailable");
    });
    if (!planned.ok) {
      console.warn("[chat/account-switch] Continuation refused", { reason: planned.reason, mode: request.mode });
      return false;
    }
    const { source, selection } = planned;
    const ids = continuationRequestIds(request.eventId);
    const throughMessageId = await latestTurnMessage(source);
    let forked: Awaited<ReturnType<ChatAccountSwitchExecutorDeps["fork"]["fork"]>>;
    try {
      forked = await deps.fork.fork(owner, source.chatId, {
        clientRequestId: ids.fork, ...(throughMessageId ? { throughMessageId } : {}), selection,
      });
    } catch (error: unknown) {
      // A fork is one transaction: these errors leave nothing behind.
      if (FORK_REFUSALS.some((refusal) => error instanceof refusal)) {
        console.warn("[chat/account-switch] Continuation fork refused", { reason: error instanceof Error ? error.name : "UnknownError" });
        return false;
      }
      throw error;
    }
    const forkChatId = forked.record.chat.id;
    const summary = buildHandoffSummary(await readHandoffSource(deps.db, {
      sourceChatId: source.chatId, sourceTurnId: source.turnId, sourceRunId: source.runId,
    }));
    const grant: AccountSwitchContinuationGrant = {
      ownerId: owner.ownerId, chatId: forkChatId, clientRequestId: ids.turn, accountRef: request.accountRef,
      claudeProfileGeneration: planned.claudeProfileGeneration,
      interactionMode: source.interactionMode, permissionMode: source.permissionMode,
    };
    try {
      const admitted = await deps.admitTurn(principal, owner, forkChatId, {
        clientRequestId: ids.turn, baseRevision: forked.record.chat.revision,
        // The instruction and the earlier run's content stay separate parts: source text never joins the instruction.
        parts: [{ type: "text", text: CONTINUATION_INSTRUCTION }, { type: "text", text: summary }],
        selection, interactionMode: source.interactionMode, permissionMode: source.permissionMode,
        ...(source.executionRoot ? { executionRoot: source.executionRoot } : {}),
      }, { [ACCOUNT_SWITCH_CONTINUATION]: grant });
      return admitted.run.id.length > 0;
    } catch (error: unknown) {
      // A durable turn means a run may exist: only a receipt read (reconcile) may settle it. If the read
      // itself fails, the outcome stays unknown and that error propagates.
      if (await durableTurn(forkChatId, ids.turn)) throw error;
      console.warn("[chat/account-switch] Continuation turn refused", {
        code: error instanceof CanonicalChatOrchestrationError ? error.safeError.code : error instanceof Error ? error.name : "UnknownError",
      });
      return false;
    }
  };

  return Object.assign(execute, {
    /** Reads the durable receipt only; never forks or admits. */
    async reconcile(request: AutomaticSwitchRequest): Promise<boolean> {
      if (owner.type !== "personal" || request.sessionRef !== sessionRef) return false;
      const ids = continuationRequestIds(request.eventId);
      const receipt = await sql<{ fork_chat_id: string | null }>`SELECT fork_chat_id FROM chat_fork_receipts
        WHERE owner_type=${owner.type} AND owner_id=${owner.ownerId} AND client_request_id=${ids.fork}`.execute(deps.db);
      const forkChatId = receipt.rows[0]?.fork_chat_id;
      return forkChatId ? (await durableTurn(forkChatId, ids.turn)) !== null : false;
    },
  });
}
