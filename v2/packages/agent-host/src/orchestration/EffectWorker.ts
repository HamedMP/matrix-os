import { HostError } from "../tools/errors.ts";
import { snapshot, checkpoint, type Checkouts } from "../tools/checkpoint.ts";
import { randomUUID } from "node:crypto";
import { ItemId, RequestId, type Approval, type ChatSession, type Turn, type ToolCall, type Item } from "../chat.ts";
import type { ProviderImage, ProviderSession, ProviderAdapter, Terminal } from "../provider/ProviderAdapter.ts";
import { failure as providerFailure } from "../provider/ProviderAdapter.ts";
import { binaryPath } from "../provider/probe.ts";
import type { EventSink } from "./EventSink.ts";
import { sessionUpdate, turnUpdate, itemUpdate } from "./EventSink.ts";

export type TurnInput = { text: string; images: readonly ProviderImage[]; cwd: string };

export function itemBase(turn: Turn) {
  return { id: ItemId.parse("itm_" + randomUUID()), sessionId: turn.sessionId, turnId: turn.id };
}
export function statusUpdates(turn: Turn, session: ChatSession) {
  const status =
    turn.status === "waiting"
      ? "needs-you"
      : turn.status === "completed"
        ? "done"
        : turn.status === "failed"
          ? "failed"
          : turn.status === "interrupted"
            ? "idle"
            : "working";
  return [turnUpdate(turn), sessionUpdate({ ...session, status, updatedAt: new Date().toISOString() })];
}
export function terminalChanges(sink: EventSink, turn: Turn, result: Terminal) {
  const changes = sink.items(turn.id).flatMap((item) => {
    if (item.type === "approval" && item.state === "pending") return [itemUpdate({ ...item, state: "cancelled" })];
    if (item.type === "tool_call" && item.status === "running")
      return [itemUpdate({ ...item, status: result.status === "failed" ? "failed" : "cancelled" })];
    return [];
  });
  const failure = result.status === "failed" ? result.failure : null;
  if (failure) changes.push(itemUpdate({ ...itemBase(turn), type: "error", failure }));
  const settled = {
    ...turn,
    status: result.status,
    failure,
    usage: result.usage ?? null,
    endedAt: new Date().toISOString(),
  };
  const session = sink.session(turn.sessionId);
  if (result.status !== "completed" && session.queue?.items.length) {
    session.queue.paused = "Previous turn stopped";
    session.queue.revision++;
  }
  return [...changes, ...statusUpdates(settled, session)];
}

export class EffectWorker {
  private sink: EventSink;
  readonly turn: Turn;
  private controller = new AbortController();
  private pending = new Map<RequestId, { item: Approval; resolve: (allow: boolean) => void }>();
  private blocks = new Map<string, Extract<Item, { type: "assistant_message" | "reasoning" }>>();
  private tools = new Map<string, ToolCall>();
  private settled = false;
  private sendSteer?: (text: string) => Promise<void>;
  async steer(text: string) {
    if (this.settled || !this.sendSteer) throw new HostError("This turn is not accepting directions.");
    await this.sendSteer(text);
    this.sink.commit(this.turn.sessionId, [
      itemUpdate({ ...itemBase(this.turn), type: "user_message", text, attachments: [] }),
    ]);
  }
  constructor(sink: EventSink, turn: Turn) {
    this.sink = sink;
    this.turn = turn;
  }
  private status(status: Turn["status"]) {
    return statusUpdates({ ...this.turn, status }, this.sink.session(this.turn.sessionId));
  }
  answer(
    id: RequestId,
    decision: "approve" | "deny" | "cancel",
    receipt?: { id: string; digest: string; body: string },
  ) {
    const request = this.pending.get(id);
    if (!request) throw new Error("Unknown approval");
    const state = decision === "approve" ? "approved" : decision === "deny" ? "denied" : "cancelled";
    this.sink.commit(
      this.turn.sessionId,
      [itemUpdate({ ...request.item, state }), ...this.status(this.pending.size > 1 ? "waiting" : "running")],
      { receipt },
    );
    this.pending.delete(id);
    request.resolve(decision === "approve");
  }
  private approve: ProviderSession["approve"] = async (command, signal) => {
    if (this.settled || signal.aborted || command.length > 131072 || !command.trim() || this.pending.size >= 32)
      return false;
    const requestId = RequestId.parse("req_" + randomUUID());
    const item: Approval = { ...itemBase(this.turn), type: "approval", requestId, command, state: "pending" };
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.sink.commit(this.turn.sessionId, [itemUpdate(item), ...this.status("waiting")]);
    this.pending.set(requestId, { item, resolve });
    const cancel = () => {
      if (this.pending.has(requestId)) this.answer(requestId, "cancel");
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await promise;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  };
  private delta: ProviderSession["delta"] = (key, type, text, final) => {
    if (this.settled || !text) return;
    const previous = this.blocks.get(key);
    const item = previous ?? { ...itemBase(this.turn), type, text: "" };
    if (final && !text.startsWith(item.text)) {
      this.sink.commit(this.turn.sessionId, [itemUpdate({ ...item, text })]);
      item.text = text;
    } else {
      const chunk = final ? text.slice(item.text.length) : text;
      if (!chunk) return;
      this.sink.commit(this.turn.sessionId, [
        ...(previous ? [] : [itemUpdate(item)]),
        { kind: "text-delta", itemId: item.id, offset: item.text.length, chunk },
      ]);
      item.text += chunk;
    }
    this.blocks.set(key, item);
  };
  private tool: ProviderSession["tool"] = (key, update) => {
    if (this.settled) return;
    const tool: ToolCall = {
      ...(this.tools.get(key) ?? {
        ...itemBase(this.turn),
        type: "tool_call",
        status: "running",
        name: "Tool",
        title: "Tool",
        inputPreview: "",
        outputBytes: 0,
      }),
      ...update,
    };
    tool.inputPreview = tool.inputPreview.slice(0, 4096);
    tool.name = tool.name.slice(0, 256);
    tool.title = tool.title.slice(0, 512);
    this.sink.commit(this.turn.sessionId, [itemUpdate(tool)]);
    this.tools.set(key, tool);
  };
  finish(result: Terminal, receipt?: { id: string; digest: string; body: string }) {
    if (this.settled) return;
    this.sink.commit(this.turn.sessionId, terminalChanges(this.sink, this.turn, result), { receipt });
    this.settled = true;
    for (const request of this.pending.values()) request.resolve(false);
    this.pending.clear();
    this.controller.abort();
  }
  private notice: ProviderSession["notice"] = (title, message, server) => {
    if (this.settled || (server && this.sink.hasNotice(this.turn.sessionId, server.slice(0, 120)))) return;
    this.sink.commit(this.turn.sessionId, [
      itemUpdate({
        ...itemBase(this.turn),
        type: "notice",
        title: title.slice(0, 200),
        message: message.slice(0, 1000),
        server: server?.slice(0, 120) ?? null,
      }),
    ]);
  };
  async run(adapter: ProviderAdapter, input: TurnInput, checkouts: Checkouts) {
    if (this.settled) return;
    let checkout: Awaited<ReturnType<Checkouts["enter"]>> = null;
    try {
      const selection = this.turn.selection;
      const binary = await binaryPath(selection.harness);
      if (this.settled) return;
      if (!binary) throw new Error("Harness unavailable");
      const sessionId = this.turn.sessionId;
      const own = this.sink.native(sessionId);
      const parentId = this.sink.session(sessionId).parentId;
      const fork = own === null && parentId !== null;
      checkout = await checkouts.enter(input.cwd);
      const before = checkout && !checkout.lease.overlap ? await snapshot(input.cwd, checkout.root) : null;
      if (this.settled) return;
      const result = await adapter({
        binary,
        text: input.text,
        images: input.images,
        cwd: input.cwd,
        fork,
        notice: this.notice,
        selection,
        nativeThreadId: own ?? (fork && parentId ? this.sink.native(parentId) : null),
        signal: this.controller.signal,
        bindSteer: (send) => {
          this.sendSteer = send;
        },
        started: (native) => {
          if (!this.settled) this.sink.commit(sessionId, this.status("running"), { native });
        },
        delta: this.delta,
        tool: this.tool,
        approve: this.approve,
      });
      if (checkout && before && !this.settled) {
        const point = await checkpoint(input.cwd, checkout.root, before);
        if (point && !checkout.lease.overlap) this.turn.checkpoint = point;
      }
      this.finish(result);
    } catch (error) {
      this.finish({
        status: "failed",
        failure:
          error instanceof Error
            ? providerFailure(error)
            : { class: "unknown", message: "The turn failed.", retryable: true, resetAt: null },
      });
    } finally {
      checkout?.release();
    }
  }
}
