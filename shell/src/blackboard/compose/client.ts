/**
 * The compose turn client (spec 2797 → REST and WebSocket; Failure modes).
 *
 * The platform proxy ends HTTP requests after 30 s and a real turn takes
 * longer, so the client never waits on one request:
 *
 * 1. `POST /api/blackboard/compose` answers 202 `{ turnId }` at once. Frames
 *    for the turn that arrive before that reply are kept and replayed.
 * 2. The turn is followed over `compose.*` frames on `/ws/blackboard`:
 *    `status` moves the composer's steps, `op` grows the draft (drawn on a
 *    local copy only), `ask` opens the host's question card, `done` reloads
 *    the committed revision and then drops the draft, `failed` drops the draft
 *    and shows an allowlisted message.
 * 3. When the socket is not open at the start, or drops mid-turn, the client
 *    polls `GET /compose/:turnId` every 1.5 s until the turn ends, for at most
 *    3 minutes from the start. A turn waiting on a question stops the polling
 *    until the owner answers.
 *
 * Stop and answers go through their routes and change local state only after
 * the gateway accepts them. Every request has a timeout.
 */
import { TurnIdSchema } from "@matrix-os/contracts/blackboard";
import type { ComposerPhase, TrustAnswer, TrustRequest } from "../host/types";
import { isComposeFrame, type ComposeFrame, type ServerFrame } from "./frames";
import { GENERIC_MESSAGE, logFailure, replyMessage, safeMessage, STOPPED_MESSAGE, TIMEOUT_MESSAGE } from "./messages";
import type { BlackboardSocket, SocketEvent } from "./socket";
import { createComposeStore, type ComposeState, type ComposeStore } from "./store";
import { readSnapshot, type TurnSnapshot } from "./snapshot";
import { gatewayHref } from "../host/gateway-href";

const POLL_MS = 1_500;
const CAP_MS = 180_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_DRAFT_OPS = 2_000;
const MAX_EARLY_FRAMES = 64;
const MAX_TRUST_QUEUE = 5;
const MAX_NOTE = 2_000;

export const COMPOSE_STEPS = ["Planning", "Reading your data", "Laying it out", "Checking"] as const;
const STEP_INDEX = { plan: 0, data: 1, layout: 2, check: 3 } as const;
const WAITING_NOTE = "Waiting for your answer";

function thinking(step: number): ComposerPhase {
  return { kind: "thinking", note: COMPOSE_STEPS[step]!, steps: COMPOSE_STEPS, step };
}

export interface ComposeRequest {
  text: string;
  context: { viewId?: string; nodeIds?: string[] };
}

export interface ComposeClientOptions {
  gatewayUrl: string;
  socket: Pick<BlackboardSocket, "listen" | "send" | "open">;
  /** Reloads the committed view (and the space); the draft is dropped once it settles. */
  onCommitted(viewId: string, revision: number | null): Promise<void>;
  store?: ComposeStore;
  pollMs?: number;
  capMs?: number;
}

interface Turn {
  id: string;
  viewId: string | null;
  startedAt: number;
  polling: boolean;
  waiting: boolean;
  ended: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

export class ComposeClient {
  readonly store: ComposeStore;
  private turn: Turn | null = null;
  private starting = false;
  private early: ComposeFrame[] = [];
  private unlisten: (() => void) | null = null;

  constructor(private readonly options: ComposeClientOptions) {
    this.store = options.store ?? createComposeStore();
    this.start();
  }

  /** Listens to the socket; called again after `dispose` when the surface mounts anew. */
  start(): void {
    this.unlisten ??= this.options.socket.listen((event) => this.onSocket(event));
  }

  get busy(): boolean {
    return this.starting || (this.turn !== null && !this.turn.ended);
  }

  async send(request: ComposeRequest): Promise<void> {
    if (this.busy) return;
    this.starting = true;
    this.early = [];
    this.set({ phase: thinking(0), ask: null, draft: null, committed: null });
    const turnId = await this.begin(request).finally(() => {
      this.starting = false;
    });
    const early = this.early;
    this.early = [];
    if (!turnId) return;
    this.turn = { id: turnId, viewId: request.context.viewId ?? null, startedAt: Date.now(), polling: false, waiting: false, ended: false, timer: null };
    for (const frame of early) this.onFrame(frame);
    if (!this.options.socket.open) this.startPolling();
  }

  async stop(): Promise<void> {
    const turn = this.live();
    if (!turn) return;
    try {
      const response = await this.request(`/api/blackboard/compose/${turn.id}/stop`, { method: "POST", body: "{}" });
      if (response.ok) return this.fail(turn, STOPPED_MESSAGE);
      if (response.status === 404) return this.fail(turn, GENERIC_MESSAGE);
      console.warn("[blackboard] stop refused:", response.status);
    } catch (error) {
      logFailure("compose stop", error);
    }
  }

  async answer(questionId: string, answer: string): Promise<void> {
    const turn = this.live();
    if (!turn || this.state().ask?.questionId !== questionId) return;
    try {
      const response = await this.request(`/api/blackboard/compose/${turn.id}/answer`, { method: "POST", body: JSON.stringify({ questionId, answer }) });
      // The question closed meanwhile (answered elsewhere, or expired): the turn's own frames say what happens next.
      if (response.status === 409) {
        this.set({ ask: null });
        return;
      }
      if (!response.ok) {
        console.warn("[blackboard] answer refused:", response.status);
        return;
      }
    } catch (error) {
      logFailure("compose answer", error);
      return;
    }
    this.set({ ask: null });
    if (turn.waiting) {
      turn.waiting = false;
      turn.startedAt = Date.now();
      this.set({ phase: thinking(0) });
      if (!this.options.socket.open) this.startPolling();
    }
  }

  /** Sends the owner's answer; the prompt closes when the gateway resolves it. */
  answerTrust(id: string, answer: TrustAnswer): void {
    if (this.state().trust?.id !== id) return;
    if (!this.options.socket.send({ type: "trust.answer", id, answer })) console.warn("[blackboard] trust answer not sent");
  }

  /** After Undo: the composer shows the outcome and the turn can no longer be undone. */
  settle(phase: Extract<ComposerPhase, { kind: "done" | "error" }>): void {
    if (this.busy) return;
    this.set({ phase, committed: null });
  }

  /** Stops listening and polling. A running turn goes on in the gateway; its result shows on the next load. */
  dispose(): void {
    this.unlisten?.();
    this.unlisten = null;
    if (this.turn) this.end(this.turn);
  }

  // ── Turn lifecycle ──────────────────────────────────────────────────────

  private async begin(request: ComposeRequest): Promise<string | null> {
    try {
      const response = await this.request("/api/blackboard/compose", {
        method: "POST",
        body: JSON.stringify({ text: request.text, model: "auto", context: request.context }),
      });
      if (!response.ok) {
        this.set({ phase: { kind: "error", message: await replyMessage(response) } });
        return null;
      }
      const body: unknown = await response.json();
      const parsed = TurnIdSchema.safeParse(typeof body === "object" && body !== null ? (body as { turnId?: unknown }).turnId : undefined);
      if (parsed.success) return parsed.data;
      console.warn("[blackboard] compose answered without a turn id");
    } catch (error) {
      logFailure("compose start", error);
    }
    this.set({ phase: { kind: "error", message: GENERIC_MESSAGE } });
    return null;
  }

  private onSocket(event: SocketEvent): void {
    if (event.kind === "closed") {
      const turn = this.live();
      if (turn && !turn.waiting) this.startPolling();
      return;
    }
    if (event.kind === "frame") this.onServerFrame(event.frame);
  }

  private onServerFrame(frame: ServerFrame): void {
    if (frame.type === "trust.request") return this.openTrust(frame.request);
    if (frame.type === "trust.resolved") return this.resolveTrust(frame.id);
    if (!isComposeFrame(frame)) return;
    if (this.starting) {
      if (this.early.length < MAX_EARLY_FRAMES) this.early.push(frame);
      return;
    }
    this.onFrame(frame);
  }

  private onFrame(frame: ComposeFrame): void {
    const turn = this.live();
    if (!turn || frame.turnId !== turn.id) return;
    switch (frame.type) {
      case "compose.status":
        if (frame.step === "waiting") {
          turn.waiting = true;
          this.set({ phase: { kind: "thinking", note: WAITING_NOTE } });
        } else {
          this.set({ phase: thinking(STEP_INDEX[frame.step]) });
        }
        return;
      case "compose.op": {
        turn.viewId ??= frame.viewId;
        const draft = this.state().draft;
        const ops = draft?.turnId === turn.id ? draft.ops : [];
        if (ops.length + frame.ops.length > MAX_DRAFT_OPS) return;
        this.set({ draft: { turnId: turn.id, viewId: frame.viewId, ops: [...ops, ...frame.ops] } });
        return;
      }
      case "compose.ask":
        this.set({ ask: { questionId: frame.questionId, text: frame.text, options: frame.options } });
        return;
      case "compose.done":
        void this.done(turn, frame.viewId, frame.revision, frame.summary);
        return;
      case "compose.failed":
        this.fail(turn, safeMessage(frame.message));
    }
  }

  private async done(turn: Turn, viewId: string | null, revision: number | null, summary: string): Promise<void> {
    if (turn.ended) return;
    this.end(turn);
    const note = summary.trim().slice(0, MAX_NOTE) || "Done";
    this.set({ phase: { kind: "done", note }, ask: null, committed: viewId ? { turnId: turn.id, viewId, revision } : null });
    if (viewId) {
      try {
        await this.options.onCommitted(viewId, revision);
      } catch (error) {
        logFailure("committed view reload", error);
      }
    }
    if (this.state().draft?.turnId === turn.id) this.set({ draft: null });
  }

  private fail(turn: Turn, message: string): void {
    if (turn.ended) return;
    this.end(turn);
    this.set({ phase: { kind: "error", message }, ask: null, draft: null });
  }

  private end(turn: Turn): void {
    turn.ended = true;
    turn.polling = false;
    if (turn.timer) clearTimeout(turn.timer);
    turn.timer = null;
  }

  // ── Polling fallback ────────────────────────────────────────────────────

  private startPolling(): void {
    const turn = this.live();
    if (!turn || turn.polling) return;
    turn.polling = true;
    this.schedule(turn);
  }

  private schedule(turn: Turn): void {
    if (turn.ended || !turn.polling) return;
    turn.timer = setTimeout(() => void this.poll(turn), this.options.pollMs ?? POLL_MS);
  }

  private async poll(turn: Turn): Promise<void> {
    turn.timer = null;
    if (turn !== this.turn || turn.ended || !turn.polling) return;
    if (Date.now() - turn.startedAt >= (this.options.capMs ?? CAP_MS)) return this.fail(turn, TIMEOUT_MESSAGE);
    let snapshot: TurnSnapshot | null = null;
    try {
      const response = await this.request(`/api/blackboard/compose/${turn.id}`, { method: "GET" });
      if (response.status === 404) return this.fail(turn, GENERIC_MESSAGE);
      if (response.ok) snapshot = readSnapshot(await response.json());
      else console.warn("[blackboard] turn poll refused:", response.status);
    } catch (error) {
      logFailure("turn poll", error);
    }
    if (turn.ended) return;
    if (snapshot) this.onSnapshot(turn, snapshot);
    this.schedule(turn);
  }

  private onSnapshot(turn: Turn, snapshot: TurnSnapshot): void {
    if (snapshot.question && this.state().ask?.questionId !== snapshot.question.questionId) this.set({ ask: snapshot.question });
    switch (snapshot.status) {
      case "running":
        return;
      case "waiting":
        turn.waiting = true;
        turn.polling = false;
        this.set({ phase: { kind: "thinking", note: WAITING_NOTE } });
        return;
      case "done":
        void this.done(turn, snapshot.viewId ?? turn.viewId, snapshot.revision, snapshot.summary);
        return;
      default:
        this.fail(turn, safeMessage(snapshot.message));
    }
  }

  // ── Trust prompts ───────────────────────────────────────────────────────

  private openTrust(request: TrustRequest): void {
    const { trust, trustQueue } = this.state();
    if (!trust) return this.set({ trust: request });
    if (trust.id === request.id || trustQueue.some((queued) => queued.id === request.id)) return;
    if (trustQueue.length >= MAX_TRUST_QUEUE) {
      console.warn("[blackboard] trust prompt queue full");
      return;
    }
    this.set({ trustQueue: [...trustQueue, request] });
  }

  private resolveTrust(id: string): void {
    const { trust, trustQueue } = this.state();
    if (trust?.id === id) {
      this.set({ trust: trustQueue[0] ?? null, trustQueue: trustQueue.slice(1) });
      return;
    }
    if (trustQueue.some((queued) => queued.id === id)) this.set({ trustQueue: trustQueue.filter((queued) => queued.id !== id) });
  }

  // ── Plumbing ────────────────────────────────────────────────────────────

  private live(): Turn | null {
    return this.turn && !this.turn.ended ? this.turn : null;
  }

  private state(): ComposeState {
    return this.store.getState();
  }

  private set(patch: Partial<ComposeState>): void {
    this.store.setState(patch);
  }

  private request(path: string, init: RequestInit): Promise<Response> {
    return fetch(gatewayHref(this.options.gatewayUrl, path), {
      cache: "no-store",
      ...init,
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }
}
