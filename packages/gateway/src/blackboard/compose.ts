/**
 * Compose turns (spec 2797 → Kernel generation pipeline, Failure modes). A
 * turn starts only after its route resolves and, for Matrix AI, the owner has
 * budget: a refusal holds nothing. `start` answers at once with the turn id
 * (the platform proxy ends requests at 30 s; a turn can take longer) and the
 * shell follows the turn over `compose.*` frames or `GET /compose/:turnId`.
 *
 * The draft never reaches Postgres before `views_commit`, so a stopped, timed
 * out or failed turn leaves the view byte-identical. The 90 s turn clock
 * pauses while the owner answers a `views_ask`; a question unanswered for 2
 * minutes stops the turn with "Waiting for your answer" and keeps the draft 10
 * minutes so an answer can resume it.
 */
import { randomBytes } from "node:crypto";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { COMPOSE_SYSTEM_PROMPT, composeUserMessage, type BlackboardAskResult, type BlackboardToolDeps, type BlackboardToolResult } from "@matrix-os/kernel";
import type { FundedAiFundingSummaryReader } from "../funded-ai-funding-summary-client.js";
import type { RequestPrincipal } from "../request-principal.js";
import { commitDraft } from "./compose-commit.js";
import { emptyView, outline, TurnDraft } from "./compose-drafts.js";
import { ComposeModelError } from "./compose-funded.js";
import { invalidMessage, ownerReason } from "./compose-reasons.js";
import { overrideIssues, summaryWithNotes, TASTE_RULE_LABELS, turnOverrides } from "./compose-overrides.js";
import { checkSpaceTheme, READABILITY_WARNING } from "./space-theme.js";
import { ComposeRefusal, composeWeight, hasMatrixBudget, listComposeRoutes, NO_OWN_ROUTES, ownFallback, resolveComposeRoute, type ComposeModel, type ComposeRoute, type OwnComposeRoutes } from "./compose-routing.js";
import type { ComposeTurnStore } from "./compose-store.js";
import { COMPOSE_LIMITS, ComposeLimitError, ComposeTurnRegistry, type ComposeLimits, type ComposeTurn } from "./compose-turns.js";
import { createTurnTools, type ComposeFrame, type TurnHost } from "./compose-workspace.js";
import { revisionPass, type FirstCommit } from "./compose-critic.js";
import type { TurnCritic } from "./critic.js";
import { newViewId } from "./ids.js";
import type { BlackboardRepository } from "./repository.js";
import type { BlackboardService } from "./service.js";
import { validateView, type BlockCatalog } from "./validate.js";

export const COMPOSE_MESSAGES: Record<string, string> = {
  stopped: "Stopped. Your view is unchanged.",
  timeout: "Matrix took too long. Your view is unchanged.",
  view_changed: "This view changed while Matrix was working.",
  space_changed: "Your space changed while Matrix was working.",
  invalid: "Matrix could not build that view. Try saying it another way.",
  incomplete: "Matrix stopped before saving. Your view is unchanged.",
  model: "Matrix could not reach your AI model. Check AI providers in Settings.",
  no_budget: "Your Matrix AI credit is used up. Add credit or connect your own AI in Settings.",
  expired: "The question expired. Your view is unchanged.",
  unavailable: "Something went wrong. Try again.",
};
const MAX_COMMIT_ATTEMPTS = 3;
const SNAPSHOT_TIMEOUT_MS = 10_000;

export interface ComposeRunInput {
  route: ComposeRoute;
  turnId: string;
  /** The turn's draft view, and whether it is a new one. */
  viewId: string;
  isNewView: boolean;
  deps: BlackboardToolDeps;
  system: string;
  prompt: string;
  signal: AbortSignal;
  /** The owner's space as it is now (theme, composer): for runners without tools. */
  space?: () => Promise<unknown>;
}
export type ComposeRunner = (input: ComposeRunInput) => Promise<{ text: string; tokensIn: number; tokensOut: number }>;

export interface ComposeServiceDeps {
  repository: BlackboardRepository;
  service: Pick<BlackboardService, "committed" | "blocks">;
  hub: { broadcastOwner(ownerId: string, message: unknown): void };
  catalog: BlockCatalog;
  store: ComposeTurnStore;
  providers: { getSnapshot(options?: { signal?: AbortSignal }): Promise<AiProviderSnapshotV3> };
  /** Present only when Matrix AI funding is configured on this runtime. */
  funded?: { summary: FundedAiFundingSummaryReader };
  /** The owner's runnable own-subscription routes without tools (App AI), for single-shot turns. */
  ownAi?: { routes(signal: AbortSignal): Promise<OwnComposeRoutes> };
  run: ComposeRunner;
  /** The compose turn's system prompt: the built-in instructions plus the `matrix-blackboard` skill, loaded at startup. */
  system?: string;
  sampleSources(principal: RequestPrincipal): Promise<unknown>;
  /** Owner-made blocks (rung 3); without them `blocks_create` answers `blocks_unavailable`. */
  ownerBlocks?: TurnHost["ownerBlocks"];
  /** The design critic (stage 3). Without it, or without a vision route, turns end as composed. */
  critic?: TurnCritic;
  limits?: ComposeLimits;
  now?: () => number;
  log: { warn(message: string, detail?: Record<string, string>): void };
}

export interface ComposeStartInput {
  ownerId: string;
  principal: RequestPrincipal;
  text: string;
  model: ComposeModel;
  context: { viewId?: string; nodeIds?: string[] };
}

interface Runtime {
  route: ComposeRoute;
  principal: RequestPrincipal;
  nodeIds?: string[];
  timer: ReturnType<typeof setTimeout> | null;
  remainingMs: number;
  since: number;
  commits: number;
  /** A commit transaction is in flight: a stop or timeout waits for its outcome. */
  committing: boolean;
  deferredFailure?: string;
  sources?: Promise<unknown>;
  /** The route the critic reviews on, or null when it does not run for this turn. */
  criticRoute: ComposeRoute | null;
  /** The commit the critic sent back for one revision pass; it stands if the pass saves nothing. */
  first?: FirstCommit;
  /** Earlier turns on this view, oldest first, for the model's context. */
  history?: Array<{ prompt: string; outcome: string | null; status: string }>;
}

const HISTORY_TURNS = 8;

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export class ComposeService implements TurnHost {
  readonly registry: ComposeTurnRegistry;
  readonly catalog: BlockCatalog;
  private readonly runtimes = new WeakMap<ComposeTurn, Runtime>();
  private readonly limits: ComposeLimits;
  private readonly now: () => number;
  private closed = false;

  constructor(private readonly deps: ComposeServiceDeps) {
    this.limits = deps.limits ?? COMPOSE_LIMITS;
    this.now = deps.now ?? Date.now;
    this.registry = new ComposeTurnRegistry(this.limits, this.now);
    this.catalog = deps.catalog;
  }

  async routes(signal: AbortSignal) {
    const [snapshot, own] = await Promise.all([this.deps.providers.getSnapshot({ signal }), this.ownRoutes(signal)]);
    return listComposeRoutes(snapshot, this.now(), own);
  }

  /** Fails closed: an unreadable App AI catalog offers no own-subscription route. */
  private async ownRoutes(signal: AbortSignal): Promise<OwnComposeRoutes> {
    if (!this.deps.ownAi) return NO_OWN_ROUTES;
    try {
      return await this.deps.ownAi.routes(signal);
    } catch (error) {
      this.deps.log.warn("[blackboard/compose] own routes unavailable", { error: errorName(error) });
      return NO_OWN_ROUTES;
    }
  }

  /** Refusals (no route, no budget, limits) throw before anything is held or stored. */
  async start(input: ComposeStartInput): Promise<{ turnId: string }> {
    if (this.closed) throw new ComposeLimitError("closed");
    const existing = input.context.viewId ? await this.deps.repository.getView(input.ownerId, input.context.viewId) : null;
    const signal = AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS);
    const weight = composeWeight({ text: input.text, ...input.context });
    const [snapshot, own] = await Promise.all([this.deps.providers.getSnapshot({ signal }), this.ownRoutes(signal)]);
    let route = resolveComposeRoute(snapshot, input.model, this.now(), weight, own);
    // Matrix AI without budget: on Auto the owner's own subscription runs instead; an explicit pick is kept.
    if (route.runner === "funded" && !(this.deps.funded && await hasMatrixBudget(this.deps.funded.summary, signal))) {
      const fallback = input.model === "auto" ? ownFallback(own) : null;
      if (!fallback) throw new ComposeRefusal(this.deps.funded ? "no_budget" : "no_route");
      route = fallback;
    }
    const viewId = input.context.viewId ?? newViewId(this.now());
    const draft = new TurnDraft(existing
      ? { viewId, isNew: false, base: existing.view, baseRevision: existing.revision }
      : { viewId, isNew: true, base: emptyView(viewId), baseRevision: null });
    const history = existing ? await this.priorTurns(input.ownerId, viewId) : [];
    const turn = this.registry.admit({ ownerId: input.ownerId, viewId, text: input.text, draft });
    try {
      await this.deps.store.insert({ id: turn.id, ownerId: input.ownerId, viewId: existing ? viewId : null, prompt: input.text, model: route.modelId });
    } catch (error) {
      this.registry.end(turn, "failed");
      throw error;
    }
    this.runtimes.set(turn, {
      route, principal: input.principal, ...(input.context.nodeIds ? { nodeIds: input.context.nodeIds } : {}),
      timer: null, remainingMs: this.limits.turnMs, since: this.now(), commits: 0, committing: false,
      criticRoute: this.deps.critic?.routeFor(snapshot, route) ?? null,
      ...(history.length > 0 ? { history } : {}),
    });
    this.launch(turn);
    return { turnId: turn.id };
  }

  /** The owner's compose history, newest first: what each turn asked, did or why it failed. */
  history(ownerId: string, options: { viewId?: string; limit: number }) {
    return this.deps.store.recent(ownerId, options);
  }

  /** Earlier finished turns on the view, oldest first; history is context, so a failed read gives none. */
  private async priorTurns(ownerId: string, viewId: string): Promise<NonNullable<Runtime["history"]>> {
    try {
      const rows = await this.deps.store.recent(ownerId, { viewId, limit: HISTORY_TURNS });
      return rows.filter((row) => row.status !== "running" && row.status !== "waiting").reverse()
        .map((row) => ({ prompt: row.prompt, outcome: row.outcome, status: row.status }));
    } catch (error) {
      this.deps.log.warn("[blackboard/compose] history unavailable", { error: errorName(error) });
      return [];
    }
  }

  get(ownerId: string, turnId: string) {
    const turn = this.registry.get(ownerId, turnId);
    if (!turn) return null;
    return {
      turnId: turn.id, status: turn.state, viewId: turn.viewId,
      ...(turn.result ? turn.result : {}),
      ...(turn.error ? { error: turn.error } : {}),
      ...(turn.ask ? { question: { questionId: turn.ask.questionId, text: turn.ask.text, options: turn.ask.options } } : {}),
    };
  }

  /** "not_found" for another owner's or a swept turn; "stale" when no such question is open. */
  answer(ownerId: string, turnId: string, questionId: string, answer: string): "ok" | "not_found" | "stale" {
    const turn = this.registry.get(ownerId, turnId);
    if (!turn) return "not_found";
    if (!turn.ask || turn.ask.questionId !== questionId) return "stale";
    if (turn.state === "running" && turn.ask.resolve) {
      turn.ask.resolve(answer);
      return "ok";
    }
    if (turn.state !== "waiting") return "stale";
    const runtime = this.runtimes.get(turn);
    if (!runtime) return "stale";
    this.registry.resume(turn);
    const question = turn.ask.text;
    turn.ask = null;
    runtime.remainingMs = this.limits.turnMs;
    this.deps.store.resume(turn.id).catch((error: unknown) => this.deps.log.warn("[blackboard/compose] resume not recorded", { error: errorName(error) }));
    this.launch(turn, { question, answer });
    return "ok";
  }

  stop(ownerId: string, turnId: string): boolean {
    const turn = this.registry.get(ownerId, turnId);
    if (!turn) return false;
    this.fail(turn, "stopped");
    return true;
  }

  /** Startup step 3. */
  failOrphans(): Promise<number> {
    return this.deps.store.failOrphans();
  }

  /** Periodic: drops finished turns, and drafts of questions nobody answered in 10 minutes. */
  sweep(): void {
    for (const turn of this.registry.sweep()) this.record(turn, "failed", "expired");
  }

  /** Shutdown: refuse new turns, stop running ones, discard every draft. */
  close(): void {
    this.closed = true;
    for (const turn of this.registry.close()) {
      const runtime = this.runtimes.get(turn);
      if (runtime?.timer) clearTimeout(runtime.timer);
      turn.state = "failed";
      turn.ask?.resolve?.(null);
      turn.controller.abort();
    }
  }

  // ── TurnHost: what one turn's tools may use ─────────────────────────────

  isLive(ownerId: string, turnId: string): boolean {
    return this.registry.isLive(ownerId, turnId);
  }

  frame(turn: ComposeTurn, frame: ComposeFrame): void {
    try {
      this.deps.hub.broadcastOwner(turn.ownerId, frame);
    } catch (error) {
      this.deps.log.warn("[blackboard/compose] frame not sent", { error: errorName(error) });
    }
  }

  view(ownerId: string, viewId: string) {
    return this.deps.repository.getView(ownerId, viewId);
  }

  space(ownerId: string) {
    return this.deps.repository.getOrCreateSpace(ownerId);
  }

  /** Every rule, plus the turn's own: an override only where the owner's words in this turn asked for one. */
  check(turn: ComposeTurn, view: BlackboardView) {
    return [
      ...validateView(view, { catalog: this.catalog, author: "kernel", ownerText: turn.text }),
      ...overrideIssues(view, turn.draft.base, turn),
    ];
  }

  blocks() {
    return this.deps.service.blocks();
  }

  get ownerBlocks() {
    return this.deps.ownerBlocks ?? null;
  }

  sources(turn: ComposeTurn): Promise<unknown> {
    const runtime = this.runtimes.get(turn)!;
    runtime.sources ??= this.deps.sampleSources(runtime.principal);
    return runtime.sources;
  }

  ask(turn: ComposeTurn, question: string, options: string[]): Promise<BlackboardAskResult> {
    if (turn.ask) return Promise.resolve({ answered: false });
    const questionId = `q_${randomBytes(8).toString("hex")}`;
    this.pause(turn);
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(null), this.limits.askMs);
      timer.unref?.();
      const finish = (answer: string | null) => {
        clearTimeout(timer);
        if (turn.ask?.questionId !== questionId || turn.state !== "running") return resolve({ answered: false });
        if (answer === null) {
          delete turn.ask.resolve;
          this.registry.end(turn, "waiting");
          turn.controller.abort();
          this.frame(turn, { type: "compose.status", turnId: turn.id, step: "waiting", text: "Waiting for your answer" });
          this.record(turn, "waiting");
          return resolve({ answered: false });
        }
        turn.ask = null;
        this.resumeClock(turn);
        resolve({ answered: true, answer });
      };
      turn.ask = { questionId, text: question, options, resolve: finish };
      this.frame(turn, { type: "compose.ask", turnId: turn.id, questionId, text: question, options });
    });
  }

  async commit(turn: ComposeTurn, summary: string): Promise<BlackboardToolResult> {
    const runtime = this.runtimes.get(turn)!;
    runtime.commits += 1;
    let leftOut: string[] = [];
    let outcome = await this.commitOnce(turn, runtime, this.summaryFor(turn, summary, leftOut));
    // After two failed repair rounds, the valid part of the draft is committed instead (spec 2797 → Steps 6).
    if (!outcome.ok && outcome.code === "invalid" && runtime.commits >= MAX_COMMIT_ATTEMPTS && !runtime.deferredFailure) {
      const kept = turn.draft.keepValid((view) => this.check(turn, view));
      if (kept) {
        leftOut = kept;
        outcome = await this.commitOnce(turn, runtime, this.summaryFor(turn, summary, leftOut));
      }
    }
    // A stop or timeout that arrived during the transaction lands now, unless the commit already did.
    if (!outcome.ok && runtime.deferredFailure) {
      this.fail(turn, runtime.deferredFailure);
      return { ok: false, stop: true };
    }
    if (outcome.ok) {
      const final = this.summaryFor(turn, summary, leftOut);
      const change = { viewId: turn.viewId, revision: outcome.revision, created: outcome.created, ops: turn.draft.ops, spaceRevision: outcome.spaceRevision };
      // Stage 3: the critic may send the commit back for one revision pass before the summary.
      if (outcome.revision !== null && runtime.criticRoute && this.deps.critic && !runtime.first && !runtime.deferredFailure) {
        runtime.first = { revision: outcome.revision, summary: final, change };
        this.pause(turn);
        const pass = await revisionPass({ critic: this.deps.critic, turn, route: runtime.criticRoute, space: () => this.space(turn.ownerId), view: () => this.view(turn.ownerId, turn.viewId), log: this.deps.log });
        if (turn.state !== "running") return { ok: true, revision: outcome.revision, stop: true };
        if (pass) {
          this.resumeClock(turn);
          return pass;
        }
        delete runtime.first;
      }
      this.finishCommitted(turn, { revision: outcome.revision, summary: final, change });
      return { ok: true, revision: outcome.revision, ...(leftOut.length > 0 ? { leftOut } : {}) };
    }
    if (outcome.code === "nothing") return { ok: false, message: "Nothing to save. Patch the draft first, or reply without committing." };
    if (outcome.code === "invalid" && runtime.commits < MAX_COMMIT_ATTEMPTS) return { ok: false, issues: outcome.issues };
    this.fail(turn, outcome.code, outcome.code === "invalid" ? ownerReason({ issues: outcome.issues }) : undefined);
    return { ok: false, stop: true };
  }

  private async commitOnce(turn: ComposeTurn, runtime: Runtime, summary: string) {
    runtime.committing = true;
    try {
      return await commitDraft({ repository: this.deps.repository, ownerId: turn.ownerId, turnId: turn.id, draft: turn.draft, summary, turnText: turn.text, revisionPass: runtime.first !== undefined });
    } finally {
      runtime.committing = false;
    }
  }

  /** The model's summary plus what the owner must know: rules set aside at their request, and blocks left out. */
  private summaryFor(turn: ComposeTurn, summary: string, leftOut: string[]): string {
    const notes: string[] = [];
    const rules = turnOverrides(turn.draft.doc, turn.id);
    const theme = turn.draft.space?.patch.theme;
    const kept = theme?.override?.some((entry) => entry.turnId === turn.id) ? checkSpaceTheme(theme) : null;
    const unreadable = kept?.ok === true && kept.warning !== null;
    if (unreadable && !rules.includes("contrast")) rules.push("contrast");
    if (rules.length > 0) notes.push(`Set aside: ${rules.map((rule) => TASTE_RULE_LABELS[rule]).join(", ")}`);
    if (unreadable) notes.push(READABILITY_WARNING.replace(/\.$/, ""));
    if (leftOut.length > 0) notes.push(`Left out: ${leftOut.join(", ")}`);
    return summaryWithNotes(summary, notes);
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────

  private launch(turn: ComposeTurn, answered?: { question: string; answer: string }): void {
    const runtime = this.runtimes.get(turn)!;
    this.resumeClock(turn);
    this.frame(turn, { type: "compose.status", turnId: turn.id, step: "plan", text: "Planning" });
    let deps: BlackboardToolDeps;
    try {
      deps = createTurnTools(this, turn);
    } catch (error) {
      this.deps.log.warn("[blackboard/compose] turn tools unavailable", { error: errorName(error) });
      return this.fail(turn, "unavailable");
    }
    const prompt = composeUserMessage({
      text: turn.text, viewId: turn.viewId, isNewView: turn.draft.isNew, turnId: turn.id,
      ...(runtime.nodeIds ? { nodeIds: runtime.nodeIds } : {}),
      ...(turn.draft.isNew ? {} : { outline: outline(turn.draft.doc) }),
      ...(answered ? { answered } : {}),
      ...(runtime.history ? { history: runtime.history } : {}),
    });
    const controller = turn.controller;
    this.deps.run({ route: runtime.route, turnId: turn.id, viewId: turn.viewId, isNewView: turn.draft.isNew, deps, system: this.deps.system ?? COMPOSE_SYSTEM_PROMPT, prompt, signal: controller.signal,
      space: async () => (await this.space(turn.ownerId)).space }).then(
      (result) => this.settle(turn, controller, result),
      (error: unknown) => this.settleError(turn, controller, error),
    );
  }

  private settle(turn: ComposeTurn, controller: AbortController, result: { text: string; tokensIn: number; tokensOut: number }): void {
    const tokens = result.tokensIn + result.tokensOut;
    if (turn.controller !== controller || turn.state !== "running") {
      if (turn.state === "done" && tokens > 0) this.record(turn, "done", undefined, tokens);
      return;
    }
    // A revision pass that saved nothing: the critic's first commit stands.
    const first = this.runtimes.get(turn)?.first;
    if (first) return this.finishCommitted(turn, first, tokens);
    if (turn.draft.changed) return this.fail(turn, "incomplete");
    turn.result = { revision: null, summary: "", reply: result.text };
    this.registry.end(turn, "done");
    this.clearClock(turn);
    this.frame(turn, { type: "compose.done", turnId: turn.id, viewId: turn.viewId, revision: null, summary: result.text.slice(0, 2_000) });
    this.record(turn, "done", undefined, tokens, result.text);
  }

  private settleError(turn: ComposeTurn, controller: AbortController, error: unknown): void {
    if (turn.controller !== controller || turn.state !== "running") return;
    if (error instanceof ComposeModelError) return this.fail(turn, error.code, error.reason);
    this.deps.log.warn("[blackboard/compose] turn failed", { error: errorName(error) });
    this.fail(turn, "unavailable");
  }

  /** `reason` is an owner-safe sentence (see compose-single-shot) kept in the message and the turn's outcome. */
  private fail(turn: ComposeTurn, code: string, reason?: string): void {
    if (turn.state !== "running" && turn.state !== "waiting") return;
    const runtime = this.runtimes.get(turn);
    if (runtime?.committing) {
      runtime.deferredFailure ??= code;
      return;
    }
    // A stop, timeout or failed revision pass after a committed first pass ends with that commit.
    if (runtime?.first) {
      this.deps.log.warn("[blackboard/compose] revision pass ended without a save", { code });
      this.finishCommitted(turn, runtime.first);
      turn.controller.abort();
      return;
    }
    this.registry.end(turn, code === "stopped" ? "stopped" : "failed");
    this.clearClock(turn);
    turn.error = { code, message: reason && code === "invalid" ? invalidMessage(reason) : COMPOSE_MESSAGES[code] ?? COMPOSE_MESSAGES.unavailable! };
    turn.ask?.resolve?.(null);
    turn.ask = null;
    turn.controller.abort();
    this.frame(turn, { type: "compose.failed", turnId: turn.id, ...turn.error });
    this.record(turn, code === "stopped" ? "stopped" : "failed", code, undefined, turn.error.message);
  }

  /**
   * Ends a turn whose view is saved. Subscribers hear of the critic's first
   * commit only now, with the revision pass after it, so a shell never draws
   * the first pass's ops twice.
   */
  private finishCommitted(turn: ComposeTurn, commit: FirstCommit, tokens?: number): void {
    const first = this.runtimes.get(turn)?.first;
    turn.committed = true;
    turn.result = { revision: commit.revision, summary: commit.summary };
    this.registry.end(turn, "done");
    this.clearClock(turn);
    if (first && first !== commit) this.deps.service.committed(turn.ownerId, first.change);
    this.deps.service.committed(turn.ownerId, commit.change);
    this.frame(turn, { type: "compose.done", turnId: turn.id, viewId: turn.viewId, revision: commit.revision, summary: commit.summary });
    this.record(turn, "done", undefined, tokens, commit.summary);
  }

  private record(turn: ComposeTurn, status: "waiting" | "done" | "failed" | "stopped", errorCode?: string, tokens?: number, outcome?: string): void {
    this.deps.store.finish(turn.id, { status, ...(errorCode ? { errorCode } : {}), ...(turn.committed ? { viewId: turn.viewId } : {}), ...(tokens ? { tokens } : {}), ...(outcome !== undefined ? { outcome } : {}) })
      .catch((error: unknown) => this.deps.log.warn("[blackboard/compose] turn row not updated", { error: errorName(error) }));
  }

  private resumeClock(turn: ComposeTurn): void {
    const runtime = this.runtimes.get(turn)!;
    if (runtime.timer) clearTimeout(runtime.timer);
    runtime.since = this.now();
    runtime.timer = setTimeout(() => this.fail(turn, "timeout"), Math.max(0, runtime.remainingMs));
    runtime.timer.unref?.();
  }

  private pause(turn: ComposeTurn): void {
    const runtime = this.runtimes.get(turn)!;
    if (runtime.timer) clearTimeout(runtime.timer);
    runtime.timer = null;
    runtime.remainingMs -= this.now() - runtime.since;
  }

  private clearClock(turn: ComposeTurn): void {
    const runtime = this.runtimes.get(turn);
    if (runtime?.timer) clearTimeout(runtime.timer);
    if (runtime) runtime.timer = null;
  }
}
