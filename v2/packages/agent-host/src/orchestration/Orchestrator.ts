import { updateQueue } from "./FollowUps.ts";
import { Checkouts, repoRoot, restore } from "../tools/checkpoint.ts";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import {
  SessionId,
  TurnId,
  type ChatCommand,
  type FollowUpRequest,
  type ChatSession,
  type ImageAttachment,
  type Selection,
  type Turn,
  type HarnessKind,
} from "../chat.ts";
import type { ProviderAdapter } from "../provider/ProviderAdapter.ts";
import { Attachments } from "../tools/attachments.ts";
import { resolveFolder } from "../tools/cwd.ts";
import { HostError } from "../tools/errors.ts";
import { EffectWorker, itemBase, terminalChanges } from "./EffectWorker.ts";
import { EventSink, sessionUpdate, turnUpdate, itemUpdate } from "./EventSink.ts";

export type Prepared = { readonly cwd: string | null; readonly attachments: readonly ImageAttachment[] };

const titleOf = (text: string, attachments: readonly ImageAttachment[]) =>
  Array.from(text.trim().split("\n")[0] ?? "")
    .slice(0, 60)
    .join("") || (attachments.length > 0 ? "Image" : "Chat");

export class Orchestrator {
  readonly checkouts = new Checkouts();
  readonly sink: EventSink;
  readonly attachments: Attachments;
  private stopped = false;
  private active = new Map<SessionId, EffectWorker>();
  private closing = new Map<SessionId, Promise<void>>();
  private adapters: Partial<Record<HarnessKind, ProviderAdapter>>;
  constructor(home: string, adapters: Partial<Record<HarnessKind, ProviderAdapter>>) {
    this.adapters = adapters;
    this.sink = new EventSink(home);
    this.attachments = new Attachments(home);
    for (const turn of this.sink.unfinished()) {
      this.sink.commit(turn.sessionId, terminalChanges(this.sink, turn, { status: "interrupted" }));
    }
    for (const id of this.sink.queuedSessions()) this.drain(id);
  }
  async followUp(input: FollowUpRequest) {
    if (input.action === "steer") {
      const active = this.active.get(input.sessionId);
      if (!active || active.turn.id !== input.turnId) throw new HostError("That turn has ended.");
      await active.steer(input.text);
    } else {
      await updateQueue(this, input);
      this.drain(input.sessionId);
    }
    return { ok: true };
  }
  private drain(sessionId: SessionId) {
    if (this.stopped || this.active.has(sessionId) || this.closing.has(sessionId)) return;
    const session = this.sink.session(sessionId);
    const queue = session.queue;
    const next = queue?.items[0];
    if (!queue || queue.paused || !next) return;
    const { text, selection, attachments, images, clientRequestId } = next;
    try {
      this.dispatch(
        { method: "sendMessage", params: { sessionId, text, selection, attachments, intent: "turn" } },
        { cwd: null, attachments: images },
        clientRequestId,
      );
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      this.sink.commit(sessionId, [
        sessionUpdate({
          ...session,
          queue: { ...queue, revision: queue.revision + 1, paused: "Could not start the next message" },
        }),
      ]);
    }
  }
  close() {
    this.stopped = true;
    for (const worker of this.active.values()) worker.finish({ status: "interrupted" });
    this.active.clear();
    this.sink.close();
  }
  get busy() {
    return this.checkouts.busy || this.active.size > 0 || this.closing.size > 0;
  }

  async restore(sessionId: SessionId, turnId: TurnId) {
    const cwd = this.sink.session(sessionId).cwd;
    const root = cwd && (await repoRoot(cwd));
    if (!cwd || !root) throw new HostError("This checkout is missing.");
    await this.checkouts.exclusive(root, async () => {
      const turn = this.sink.turn(sessionId, turnId);
      const point = turn.checkpoint;
      if (!point || this.active.has(sessionId)) throw new HostError("This turn cannot be restored now.");
      await restore(cwd, root, point);
      this.sink.commit(sessionId, [turnUpdate({ ...turn, checkpoint: { ...point, restored: true } })]);
    });
  }

  async prepare(command: ChatCommand): Promise<Prepared> {
    if (command.method !== "startChat" && command.method !== "sendMessage") return { cwd: null, attachments: [] };
    const attachments = await Promise.all(command.params.attachments.map((id) => this.attachments.meta(id)));
    if (command.method === "sendMessage") return { cwd: null, attachments };
    const { forkFrom } = command.params;
    if (forkFrom) {
      if (!this.sink.hasSession(forkFrom)) throw new HostError("That chat no longer exists.");
      const parent = this.sink.session(forkFrom);
      if (parent.harness !== "claude-code" && parent.harness !== "codex")
        throw new HostError("This agent cannot fork chats.");
      if (parent.harness !== command.params.selection.harness)
        throw new HostError("A side chat runs on the same harness as its chat.");
      if (!this.sink.native(forkFrom)) throw new HostError("Side chats start after the first message.");
      return { cwd: parent.cwd, attachments };
    }
    const cwd = command.params.cwd === null ? null : await resolveFolder(command.params.cwd);
    return { cwd, attachments };
  }

  dispatch(command: ChatCommand, prepared: Prepared = { cwd: null, attachments: [] }, queuedId?: string): unknown {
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
    let attachments = prepared.attachments;
    if (command.method === "startChat") {
      const params = command.params;
      selection = params.selection;
      text = params.text;
      session = {
        id: SessionId.parse("ses_" + randomUUID()),
        kind: "chat",
        computerId: params.computerId,
        projectId: params.projectId,
        title: titleOf(text, attachments),
        accountId: selection.accountId,
        harness: selection.harness,
        branch: null,
        status: "working",
        updatedAt: now,
        cwd: prepared.cwd,
        parentId: params.forkFrom,
      };
    } else {
      const latest = this.sink.latest(command.params.sessionId);
      session = { ...this.sink.session(latest.sessionId), status: "working", updatedAt: now };
      if (this.active.has(session.id)) throw new Error("Busy");
      const queue = session.queue;
      if (queue?.items.length && command.method === "sendMessage") {
        if (queue.paused || queue.items[0]?.clientRequestId !== queuedId)
          throw new HostError("A follow-up is waiting. Check the queue.");
        queue.items.shift();
        queue.revision++;
      }
      selection = command.params.selection ?? latest.selection;
      if (selection.harness !== session.harness || selection.accountId !== session.accountId)
        throw new Error("Different provider instance");
      if (command.method === "retryTurn") {
        if (command.params.turnId !== latest.id) throw new Error("Only the latest turn can be retried");
        const message = this.sink.items(latest.id).find((item) => item.type === "user_message");
        if (!message) throw new Error("Missing message");
        text = message.text;
        attachments = message.attachments;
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
      [
        sessionUpdate(session),
        turnUpdate(turn),
        itemUpdate({ ...itemBase(turn), type: "user_message", text, attachments: [...attachments] }),
      ],
      { receipt: receipt(response) },
    );
    const input = {
      text,
      cwd: session.cwd ?? homedir(),
      images: attachments.map((attachment) => ({
        path: this.attachments.path(attachment.id),
        mimeType: attachment.mimeType,
      })),
    };
    const worker = new EffectWorker(this.sink, turn);
    this.active.set(session.id, worker);
    const previousRun = this.closing.get(session.id) ?? Promise.resolve();
    const completion = previousRun
      .then(() => worker.run(adapter, input, this.checkouts))
      .finally(() => {
        if (this.active.get(session.id) === worker) this.active.delete(session.id);
        if (this.closing.get(session.id) === completion) this.closing.delete(session.id);
        this.drain(session.id);
      });
    this.closing.set(session.id, completion);
    return response;
  }
}
