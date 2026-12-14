import { createHash, randomUUID } from "node:crypto";
import {
  SessionId,
  TurnId,
  type ChatCommand,
  type ChatSession,
  type Selection,
  type Turn,
  type HarnessKind,
} from "../chat.ts";
import type { ProviderAdapter } from "../provider/ProviderAdapter.ts";
import { EffectWorker, itemBase, terminalChanges } from "./EffectWorker.ts";
import { EventSink, sessionUpdate, turnUpdate, itemUpdate } from "./EventSink.ts";

export class Orchestrator {
  readonly sink: EventSink;
  private active = new Map<SessionId, EffectWorker>();
  private closing = new Map<SessionId, Promise<void>>();
  private adapters: Partial<Record<HarnessKind, ProviderAdapter>>;
  constructor(home: string, adapters: Partial<Record<HarnessKind, ProviderAdapter>>) {
    this.adapters = adapters;
    this.sink = new EventSink(home);
    for (const turn of this.sink.unfinished()) {
      this.sink.commit(turn.sessionId, terminalChanges(this.sink, turn, { status: "interrupted" }));
    }
  }
  close() {
    for (const worker of this.active.values()) worker.finish({ status: "interrupted" });
    this.active.clear();
    this.sink.close();
  }
  get busy() {
    return this.active.size > 0 || this.closing.size > 0;
  }

  dispatch(command: ChatCommand): unknown {
    const id = command.params.clientRequestId;
    const digest = createHash("sha256").update(JSON.stringify(command)).digest("hex");
    const previous = id ? this.sink.receipt(id, digest) : undefined;
    if (previous) return JSON.parse(previous);
    const receipt = (response: unknown) => (id ? { id, digest, body: JSON.stringify(response) } : undefined);

    if (command.method === "stopTurn" || command.method === "answerRequest") {
      const worker = this.active.get(command.params.sessionId);
      if (!worker) throw new Error("No running turn");
      const response = { ok: true };
      if (command.method === "stopTurn") {
        if (worker.turn.id !== command.params.turnId) throw new Error("Not the active turn");
        worker.finish({ status: "interrupted" }, receipt(response));
        this.active.delete(command.params.sessionId);
      } else {
        worker.answer(command.params.requestId, command.params.decision, receipt(response));
      }
      return response;
    }

    const now = new Date().toISOString();
    let session: ChatSession;
    let selection: Selection;
    let text: string;
    if (command.method === "startChat") {
      const params = command.params;
      selection = params.selection;
      text = params.text;
      session = {
        id: SessionId.parse("ses_" + randomUUID()),
        kind: "chat",
        computerId: params.computerId,
        projectId: params.projectId,
        title: Array.from(text.trim().split("\n")[0] ?? "Chat")
          .slice(0, 60)
          .join(""),
        accountId: selection.accountId,
        harness: selection.harness,
        branch: null,
        status: "working",
        updatedAt: now,
      };
    } else {
      const latest = this.sink.latest(command.params.sessionId);
      session = { ...this.sink.session(latest.sessionId), status: "working", updatedAt: now };
      if (this.active.has(session.id)) throw new Error("Busy");
      selection = command.params.selection ?? latest.selection;
      if (selection.harness !== session.harness || selection.accountId !== session.accountId)
        throw new Error("Different provider instance");
      if (command.method === "retryTurn") {
        if (command.params.turnId !== latest.id) throw new Error("Only the latest turn can be retried");
        const message = this.sink.items(latest.id).find((item) => item.type === "user_message");
        if (!message) throw new Error("Missing message");
        text = message.text;
      } else text = command.params.text;
    }
    const adapter = this.adapters[selection.harness];
    if (!adapter) throw new Error("Unsupported harness");
    const turn: Turn = {
      id: TurnId.parse("trn_" + randomUUID()),
      sessionId: session.id,
      selection,
      status: "starting",
      startedAt: now,
      endedAt: null,
      failure: null,
      usage: null,
    };
    const response = { sessionId: session.id, turnId: turn.id };
    this.sink.commit(
      session.id,
      [sessionUpdate(session), turnUpdate(turn), itemUpdate({ ...itemBase(turn), type: "user_message", text })],
      { receipt: receipt(response) },
    );
    const worker = new EffectWorker(this.sink, turn);
    this.active.set(session.id, worker);
    const previousRun = this.closing.get(session.id) ?? Promise.resolve();
    const completion = previousRun
      .then(() => worker.run(adapter, text))
      .finally(() => {
        if (this.active.get(session.id) === worker) this.active.delete(session.id);
        if (this.closing.get(session.id) === completion) this.closing.delete(session.id);
      });
    this.closing.set(session.id, completion);
    return response;
  }
}
