import type { TerminalRef } from "@matrix-os/contracts";
import type { InboxSourceUpsert } from "@matrix-os/contracts/agents-orchestration";
import type { TerminalEventFrame, TerminalEventHub, TerminalEventSubscription, TerminalTabFacts } from "../../terminal-agent/events.js";
import type { InboxService } from "../inbox-service.js";
import type { GatewayInboxSource } from "./types.js";
import type { NodesService } from "../nodes-service.js";

const SOURCE = "terminal";
const MAX_TRACKED = 1_024;

function refKey(ref: TerminalRef): string {
  return `${ref.workspaceId}:${ref.tabId}`;
}

function clip(text: string | undefined, max: number): string | null {
  const clean = (text ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return clean ? clean.slice(0, max) : null;
}

/**
 * Terminal agent status (blocked / error / done) as inbox items (INB-2). Agent text
 * is untrusted: it is only ever a preview, and actions come from the kind.
 */
export function terminalStatusUpsert(tab: Pick<TerminalTabFacts, "ref" | "name" | "agentStatus" | "statusMessage">, computerId: string | null): InboxSourceUpsert | null {
  const status = tab.agentStatus;
  if (status !== "blocked" && status !== "error" && status !== "done") return null;
  const title = clip(tab.name, 80) ?? "Terminal";
  const base = {
    source: SOURCE,
    sourceRef: refKey(tab.ref),
    title,
    preview: clip(tab.statusMessage, 180),
    harness: null,
    computerId,
    target: { kind: "terminal" as const, workspaceId: tab.ref.workspaceId, tabId: tab.ref.tabId },
  };
  if (status === "blocked") {
    return { ...base, kind: "question", actions: [{ type: "open", label: "Open" }, { type: "snooze", label: "Snooze 1 day" }] };
  }
  if (status === "error") {
    return { ...base, kind: "failed", actions: [{ type: "open", label: "Open" }, { type: "dismiss", label: "Dismiss" }] };
  }
  return { ...base, kind: "done", actions: [{ type: "open", label: "Review" }, { type: "dismiss", label: "Dismiss" }] };
}

export type TabSerializer = <T>(ref: TerminalRef, work: () => Promise<T>) => Promise<T>;

/**
 * One queue per tab. The terminal's "blocked" item and an approval registering on the same tab
 * both run through it, so "is there an approval?" and the terminal item's write cannot interleave
 * with the registration (which resolves the terminal item and opens the approval card).
 * An entry lives only while work for its tab is queued.
 */
export function createTabSerializer(): TabSerializer {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(ref: TerminalRef, work: () => Promise<T>): Promise<T> => {
    const key = refKey(ref);
    const run = (tails.get(key) ?? Promise.resolve()).then(work, work);
    const tail = run.then(() => undefined, () => undefined).then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    tails.set(key, tail);
    return run;
  };
}

/** `register` queued behind the tab's terminal-status writes; everything else unchanged. */
export function serializeApprovalRegistration<T extends { register(ownerId: string, tab: TerminalRef & { title: string }, input: never): Promise<unknown> }>(approvals: T, serializeTab: TabSerializer): T {
  const register = ((ownerId: string, tab: TerminalRef & { title: string }, input: never) =>
    serializeTab(tab, () => approvals.register(ownerId, tab, input))) as T["register"];
  return { ...approvals, register };
}

/**
 * Subscribes to the terminal event hub like any client and keeps one inbox item
 * per terminal tab that reports blocked, error or done. Upserts are idempotent
 * on `(terminal, workspaceId:tabId)`, so a resnapshot after a restart repeats nothing.
 */
export function createTerminalStatusInboxSource(options: {
  hub: TerminalEventHub;
  inbox: InboxService;
  ownerId: string;
  computerId: string | null;
  /** Keeps spawned nodes' status fresh from the same facts (LIV-1). */
  nodes?: NodesService;
  /** A blocked tab whose question is a structured approval shows the approval only. */
  hasOpenApproval?: (ref: TerminalRef) => Promise<boolean>;
  /** Shared with approval registration (see `createTabSerializer`). */
  serializeTab?: TabSerializer;
}): GatewayInboxSource {
  const { inbox, ownerId, computerId } = options;
  let subscription: TerminalEventSubscription | null = null;
  let closed = false;
  // Tab facts we last saw, so a status event knows the tab name. Bounded.
  const tabs = new Map<string, TerminalTabFacts>();
  let queue: Promise<void> = Promise.resolve();

  function remember(tab: TerminalTabFacts): void {
    const key = refKey(tab.ref);
    tabs.delete(key);
    tabs.set(key, tab);
    while (tabs.size > MAX_TRACKED) {
      const oldest = tabs.keys().next().value;
      if (oldest === undefined) break;
      tabs.delete(oldest);
    }
  }

  const serializeTab = options.serializeTab ?? (<T>(_ref: TerminalRef, work: () => Promise<T>) => work());

  async function apply(tab: TerminalTabFacts): Promise<void> {
    // The approval check and the item write are one step per tab: an approval cannot register in between.
    await serializeTab(tab.ref, async () => {
      let upsert = terminalStatusUpsert(tab, computerId);
      if (upsert?.kind === "question" && options.hasOpenApproval && await options.hasOpenApproval(tab.ref)) upsert = null;
      await (upsert ? inbox.upsert(ownerId, upsert) : inbox.resolveBySource(ownerId, SOURCE, refKey(tab.ref)));
    });
    await track(tab);
  }

  async function track(tab: TerminalTabFacts) {
    await options.nodes?.track(ownerId, {
      ref: tab.ref, state: tab.state, exitCode: tab.exitCode ?? null, report: tab.nodeReport,
      ...(tab.agentStatus ? { agentStatus: tab.agentStatus } : {}),
      ...(tab.statusMessage ? { statusMessage: tab.statusMessage } : {}),
    });
  }

  /** Serialised so a tab's changes apply in stream order. */
  function enqueue(work: () => Promise<unknown>): void {
    queue = queue.then(work).then(() => undefined, (error: unknown) => {
      console.warn("[agents] terminal status source write failed:", error instanceof Error ? error.name : "unknown_error");
    });
  }

  function onFrame(frame: TerminalEventFrame): void {
    subscription?.touch();
    if (closed) return;
    if (frame.type === "snapshot") {
      for (const tab of frame.tabs) remember(tab);
      enqueue(async () => {
        for (const tab of frame.tabs) {
          // After a restart a finished tab reports no status: its done/failed item is an
          // unreviewed result, kept until the person handles it. Its node still learns that it
          // ended and with which exit code (it may have ended while the gateway was down).
          if (tab.state === "finished" && !tab.agentStatus) {
            await track(tab);
            continue;
          }
          await apply(tab);
        }
        // Items whose tab is gone from the snapshot point nowhere: clear them.
        const present = new Set(frame.tabs.map((tab) => refKey(tab.ref)));
        for (const sourceRef of await inbox.openSourceRefs(ownerId, SOURCE)) {
          if (!present.has(sourceRef)) await inbox.resolveBySource(ownerId, SOURCE, sourceRef);
        }
      });
      return;
    }
    if (frame.type !== "event") return;
    const event = frame.event;
    const key = refKey(event.ref);
    if (event.kind === "created") {
      remember(event.tab);
      enqueue(() => apply(event.tab));
    } else if (event.kind === "status") {
      const tab = tabs.get(key) ?? { ref: event.ref, name: "Terminal", cwd: "", state: "live" as const };
      const next: TerminalTabFacts = { ...tab, agentStatus: event.status ?? undefined, statusMessage: event.message, nodeReport: event.nodeReport };
      remember(next);
      enqueue(() => apply(next));
    } else if (event.kind === "title") {
      const tab = tabs.get(key);
      if (tab) {
        const next = { ...tab, name: event.name };
        remember(next);
        if (next.agentStatus) enqueue(() => apply(next));
      }
    } else if (event.kind === "finished") {
      const tab = tabs.get(key);
      if (tab?.agentStatus) {
        // Only agent tabs become items; a plain shell exiting is not activity. The exit code goes
        // with the facts: the node (and a race reading it) must tell a failed exit from a clean one.
        const next: TerminalTabFacts = { ...tab, state: "finished", exitCode: event.exitCode, nodeReport: event.nodeReport,
          agentStatus: event.exitCode === 0 ? "done" : "error",
          statusMessage: event.exitCode === 0 ? "exited 0" : `exited ${event.exitCode ?? "?"}` };
        remember(next);
        enqueue(() => apply(next));
      } else {
        // Spawned nodes learn they ended even when their tab never reported a status.
        if (tab) remember({ ...tab, state: "finished", exitCode: event.exitCode });
        enqueue(async () => { await options.nodes?.track(ownerId, {
          ref: event.ref, state: "finished", exitCode: event.exitCode ?? null, report: event.nodeReport,
        }); });
      }
    } else if (event.kind === "removed") {
      tabs.delete(key);
      enqueue(async () => {
        await inbox.resolveBySource(ownerId, SOURCE, key);
        await options.nodes?.removed(ownerId, event.ref);
      });
    }
  }

  return {
    source: SOURCE,
    start() {
      if (subscription || closed) return;
      subscription = options.hub.subscribe({
        includeNodeReports: Boolean(options.nodes),
        send: onFrame,
        close: () => {
          subscription = null;
          // Evicted (stale or capacity): come back, unless we are closing.
          if (!closed) setTimeout(() => this.start(), 1_000).unref?.();
        },
      });
    },
    async close() {
      closed = true;
      subscription?.close();
      subscription = null;
      tabs.clear();
      await queue;
    },
  };
}
