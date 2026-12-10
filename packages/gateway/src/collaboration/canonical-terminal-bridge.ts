import { createHash } from "node:crypto";
import { TerminalGridSizeSchema, TerminalRefSchema, type TerminalRef, type TerminalWorkspace } from "@matrix-os/contracts";
import { MAX_TERMINAL_SNAPSHOT_ANSI_BYTES, type TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import type { Kysely } from "kysely";
import type { OwnerCollaborationDatabase } from "./database.js";
import type { CollaborationTerminalMetadata } from "./terminal-dispatcher.js";

type TerminalRuntime = Pick<TerminalRuntimeSocketClient,
  "listWorkspaces" | "writeInput" | "terminateTab" | "attach">;
const MAX_PENDING_OUTPUT_BYTES = 2 * 1024 * 1024;
/** One attach snapshot carries the whole retained screen, which the daemon bounds separately. */
const MAX_SNAPSHOT_BYTES = MAX_TERMINAL_SNAPSHOT_ANSI_BYTES;
const ATTACH_TIMEOUT_MS = 5_000;
/** Output never refreshes the daemon viewer, which expires after two idle minutes. */
const VIEWER_KEEPALIVE_MS = 30_000;

export class CanonicalTerminalBridgeError extends Error {
  constructor() {
    super("Shared terminal is unavailable");
    this.name = "CanonicalTerminalBridgeError";
  }
}

function parseTerminalId(value: string): TerminalRef {
  const [workspaceId, tabId, extra] = value.split(":");
  if (extra !== undefined) throw new CanonicalTerminalBridgeError();
  const parsed = TerminalRefSchema.safeParse({ workspaceId, tabId });
  if (!parsed.success) throw new CanonicalTerminalBridgeError();
  return parsed.data;
}

function identity(ref: TerminalRef, tabIncarnation: string, createdAt: string): { incarnation: string; generation: number } {
  if (!/^ti_[a-f0-9]{32}$/.test(tabIncarnation)) throw new CanonicalTerminalBridgeError();
  const generation = Date.parse(createdAt);
  if (!Number.isSafeInteger(generation) || generation <= 0) throw new CanonicalTerminalBridgeError();
  return {
    incarnation: `terminal-${createHash("sha256")
      .update("matrix-collaboration-terminal-v1\0")
      .update(`${ref.workspaceId}:${ref.tabId}:${tabIncarnation}`).digest("hex").slice(0, 32)}`,
    generation,
  };
}

export function createCanonicalTerminalCollaborationBridge(options: {
  db: Kysely<OwnerCollaborationDatabase>;
  ownerId: string;
  runtime: TerminalRuntime;
  retireRoutineSource?(ref: TerminalRef, incarnation: string): void;
}) {
  const { db, ownerId, runtime } = options;
  if (!ownerId) throw new CanonicalTerminalBridgeError();
  // Spec 2710: collaborator writes to one tab run one at a time, so every
  // write's final access check (role, owner control) happens after the write
  // before it reached the terminal, not while it still waited behind it.
  const MAX_WRITE_CHAINS = 256;
  /** Writes waiting behind a slow one, per tab: bounded so a flood is refused, not buffered. */
  const MAX_QUEUED_WRITES = 64;
  const MAX_QUEUED_BYTES = 256 * 1024;
  const writes = new Map<string, { tail: Promise<void>; count: number; bytes: number }>();
  const logged = (error: unknown) => {
    console.warn("[canonical-terminal-bridge] collaborator write failed", error instanceof Error ? error.name : "UnknownError");
  };
  const serialized = (key: string, bytes: number, write: () => Promise<void>): Promise<void> => {
    let chain = writes.get(key);
    if (!chain) {
      if (writes.size >= MAX_WRITE_CHAINS) throw new CanonicalTerminalBridgeError();
      chain = { tail: Promise.resolve(), count: 0, bytes: 0 };
      writes.set(key, chain);
    }
    if (chain.count + 1 > MAX_QUEUED_WRITES || chain.bytes + bytes > MAX_QUEUED_BYTES) throw new CanonicalTerminalBridgeError();
    chain.count += 1;
    chain.bytes += bytes;
    const held = chain;
    // An earlier write's failure was already reported to its own caller; it must not stop this one.
    const next = held.tail.catch(logged).then(write);
    held.tail = next.catch(logged).finally(() => {
      held.count -= 1;
      held.bytes -= bytes;
      if (held.count === 0 && writes.get(key) === held) writes.delete(key);
    });
    return next;
  };
  /** Resolves once every collaborator write already admitted for this tab reached the terminal. */
  const drained = async (key: string): Promise<void> => {
    await writes.get(key)?.tail;
  };

  const currentTab = async (terminalId: string) => {
    const ref = parseTerminalId(terminalId);
    const workspaces = await runtime.listWorkspaces();
    const workspace = workspaces.find((item: TerminalWorkspace) => item.id === ref.workspaceId);
    const tab = workspace?.tabs.find((item) => item.id === ref.tabId);
    if (!tab || tab.workspaceId !== ref.workspaceId) return null;
    const tabIncarnation = tab.incarnation;
    if (!tabIncarnation || !/^ti_[a-f0-9]{32}$/.test(tabIncarnation)) throw new CanonicalTerminalBridgeError();
    const { incarnation, generation } = identity(ref, tabIncarnation, tab.createdAt);
    return { ref, tab, tabIncarnation, incarnation, generation };
  };

  const boundTab = async (scopeId: string, terminalId: string, incarnation: string) => {
    const binding = await db.selectFrom("collaboration_terminal_bindings")
      .selectAll().where("scope_id", "=", scopeId).where("terminal_id", "=", terminalId)
      .where("incarnation", "=", incarnation).executeTakeFirst();
    const current = await currentTab(terminalId);
    if (!binding || !current || current.incarnation !== binding.incarnation
      || current.generation !== Number(binding.execution_generation)
      || current.tabIncarnation !== binding.tab_incarnation
      || current.tab.createdAt !== new Date(binding.tab_created_at).toISOString()) {
      throw new CanonicalTerminalBridgeError();
    }
    return current;
  };

  return {
    connectOutput: async (metadata: CollaborationTerminalMetadata, handlers: {
      output(data: string, replacesHistory?: boolean): Promise<void>;
      exit(): Promise<void>;
      error(): void;
    }): Promise<{ close(): void }> => {
      if (metadata.status !== "active") throw new CanonicalTerminalBridgeError();
      const current = await boundTab(metadata.scopeId, metadata.terminalId, metadata.incarnation);
      if (current.generation !== metadata.executionGeneration) throw new CanonicalTerminalBridgeError();
      const workspaces = await runtime.listWorkspaces();
      const workspace = workspaces.find((item) => item.id === current.ref.workspaceId);
      const size = TerminalGridSizeSchema.safeParse(workspace?.canonicalSize);
      if (!size.success) throw new CanonicalTerminalBridgeError();
      let stream: ReturnType<TerminalRuntime["attach"]> | undefined;
      let closed = false;
      let attached = false;
      let pendingOutputBytes = 0;
      let pendingSnapshotBytes = 0;
      let delivery = Promise.resolve();
      let keepalive: ReturnType<typeof setInterval> | undefined;
      const stopKeepalive = () => {
        if (!keepalive) return;
        clearInterval(keepalive);
        keepalive = undefined;
      };
      const close = () => {
        if (closed) return;
        closed = true;
        stopKeepalive();
        stream?.close();
      };
      const failed = (error?: unknown) => {
        if (error !== undefined) {
          console.warn("[canonical-terminal-bridge] output delivery failed", error instanceof Error ? error.name : "UnknownError");
        }
        if (closed) return;
        close();
        handlers.error();
      };
      const queueOutput = (data: string, replacesHistory: boolean) => {
        const bytes = Buffer.byteLength(data);
        // The retained snapshot carries its own allowance, the one the daemon bounds it by.
        // Charging it to the live backlog would let one large-but-legal snapshot, still in
        // flight, reject the next output frame and disconnect every viewer of an active tab.
        const limit = replacesHistory ? MAX_SNAPSHOT_BYTES : MAX_PENDING_OUTPUT_BYTES;
        const pending = replacesHistory ? pendingSnapshotBytes : pendingOutputBytes;
        if (bytes > limit || pending + bytes > limit) {
          failed();
          return;
        }
        if (replacesHistory) pendingSnapshotBytes += bytes;
        else pendingOutputBytes += bytes;
        delivery = delivery.then(async () => {
          // Live output keeps the single-argument shape; only a snapshot declares a replacement.
          if (!closed) await (replacesHistory ? handlers.output(data, true) : handlers.output(data));
        }).catch((error: unknown) => failed(error)).finally(() => {
          if (replacesHistory) pendingSnapshotBytes -= bytes;
          else pendingOutputBytes -= bytes;
        });
      };
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new CanonicalTerminalBridgeError()), ATTACH_TIMEOUT_MS);
          timer.unref?.();
          const rejectAttach = () => {
            clearTimeout(timer);
            if (!attached) reject(new CanonicalTerminalBridgeError());
            else failed();
          };
          stream = runtime.attach({
            ref: current.ref,
            expectedIncarnation: current.tabIncarnation,
            viewerId: `collab:${metadata.scopeId}`,
            fromSeq: Number.MAX_SAFE_INTEGER,
            mode: "soft",
            size: size.data,
            onFrame(frame) {
              if (closed) return;
              if (frame.type === "attached") {
                attached = true;
                clearTimeout(timer);
                resolve();
              } else if (frame.type === "snapshot" || frame.type === "output") {
                if (!attached) { rejectAttach(); return; }
                // The daemon snapshot is the whole retained screen, not more incremental output.
                if (frame.type === "snapshot") queueOutput(frame.ansi, true);
                else queueOutput(frame.data, false);
              } else if (frame.type === "exit") {
                delivery = delivery.then(() => handlers.exit()).catch((error: unknown) => failed(error)).finally(close);
              }
            },
            onClose: rejectAttach,
            onError: rejectAttach,
          });
        });
      } catch (error: unknown) {
        close();
        throw error;
      }
      if (closed) throw new CanonicalTerminalBridgeError();
      keepalive = setInterval(() => {
        if (closed) {
          stopKeepalive();
          return;
        }
        try {
          stream?.send({ type: "ping", terminalRef: current.ref });
        } catch (error: unknown) {
          console.warn("[canonical-terminal-bridge] viewer keepalive failed", error instanceof Error ? error.name : "UnknownError");
          failed();
        }
      }, VIEWER_KEEPALIVE_MS);
      keepalive.unref?.();
      return { close };
    },
    registry: {
      get: async (terminalId: string): Promise<unknown> => {
        const current = await currentTab(terminalId);
        if (!current) return null;
        const binding = await db.selectFrom("collaboration_terminal_bindings")
          .selectAll().where("terminal_id", "=", terminalId).executeTakeFirst();
        if (binding && (binding.incarnation !== current.incarnation
          || Number(binding.execution_generation) !== current.generation
          || binding.tab_incarnation !== current.tabIncarnation
          || new Date(binding.tab_created_at).toISOString() !== current.tab.createdAt)) return null;
        const status = current.tab.status === "running" || current.tab.status === "idle" ? "active" : "exited";
        return {
          name: terminalId,
          status,
          createdAt: current.tab.createdAt,
          incarnationVerified: true,
          creatorActorId: ownerId,
          canonicalTabIncarnation: current.tabIncarnation,
          sessionIncarnation: current.incarnation,
          executionGeneration: current.generation,
          sharedControlMode: binding ? "shared" : "eligible",
          ...(binding ? { collaborationScopeId: binding.scope_id } : {}),
          // The owner's opt-in is the only source of Contributor control; absent binding means withheld.
          contributorControl: binding ? binding.contributor_control === true : false,
        };
      },
      bindCollaboration: async (terminalId: string, input: {
        scopeId: string; sessionIncarnation: string; executionGeneration: number; contributorControl: boolean;
      }): Promise<unknown> => {
        // Absent is withheld: sharing never opts Contributors into the owner's host shell.
        const contributorControl = input.contributorControl === true;
        const current = await currentTab(terminalId);
        if (!current || (current.tab.status !== "running" && current.tab.status !== "idle")
          || current.incarnation !== input.sessionIncarnation
          || current.generation !== input.executionGeneration) throw new CanonicalTerminalBridgeError();
        return db.transaction().execute(async (trx) => {
          const scope = await trx.selectFrom("collaboration_scopes")
            .select(["owner_id", "kind", "resource_id", "lifecycle"])
            .where("id", "=", input.scopeId).forUpdate().executeTakeFirst();
          if (!scope || scope.owner_id !== ownerId || scope.kind !== "terminal"
            || scope.resource_id !== terminalId || scope.lifecycle !== "private") throw new CanonicalTerminalBridgeError();
          // Fence personal actions before the binding can enable collaborative input. A failed share
          // can leave I/O live with the old source retired, which is safe for the same incarnation.
          options.retireRoutineSource?.(current.ref, current.tabIncarnation);
          await trx.insertInto("collaboration_terminal_bindings").values({
            scope_id: input.scopeId,
            owner_id: ownerId,
            terminal_id: terminalId,
            workspace_id: current.ref.workspaceId,
            tab_id: current.ref.tabId,
            tab_created_at: current.tab.createdAt,
            tab_incarnation: current.tabIncarnation,
            incarnation: current.incarnation,
            execution_generation: current.generation,
            contributor_control: contributorControl,
            created_at: new Date().toISOString(),
          }).onConflict((conflict) => conflict.column("scope_id").doNothing()).execute();
          const binding = await trx.selectFrom("collaboration_terminal_bindings")
            .selectAll().where("scope_id", "=", input.scopeId).executeTakeFirst();
          if (!binding || binding.terminal_id !== terminalId || binding.incarnation !== current.incarnation
            || binding.tab_incarnation !== current.tabIncarnation
            || Number(binding.execution_generation) !== current.generation) throw new CanonicalTerminalBridgeError();
          if (binding.contributor_control !== contributorControl) {
            // A replayed bind for the verified row carries the caller's opt-in forward inside this transaction.
            await trx.updateTable("collaboration_terminal_bindings")
              .set({ contributor_control: contributorControl })
              .where("scope_id", "=", input.scopeId).where("terminal_id", "=", terminalId)
              .where("incarnation", "=", current.incarnation).execute();
            return { ...binding, contributor_control: contributorControl };
          }
          return binding;
        });
      },
      /** The owner opts Contributors into host-shell control, or withdraws it, without unsharing the terminal. */
      setContributorControl: async (terminalId: string, input: {
        scopeId: string; sessionIncarnation: string; ownerId: string; contributorControl: boolean;
      }): Promise<unknown> => {
        if (input.ownerId !== ownerId) throw new CanonicalTerminalBridgeError();
        const contributorControl = input.contributorControl === true;
        const current = await boundTab(input.scopeId, terminalId, input.sessionIncarnation);
        if (current.tab.status !== "running" && current.tab.status !== "idle") {
          throw new CanonicalTerminalBridgeError();
        }
        const updated = await db.updateTable("collaboration_terminal_bindings")
          .set({ contributor_control: contributorControl })
          .where("scope_id", "=", input.scopeId).where("terminal_id", "=", terminalId)
          .where("incarnation", "=", input.sessionIncarnation).where("owner_id", "=", ownerId)
          .returningAll().executeTakeFirst();
        if (!updated) throw new CanonicalTerminalBridgeError();
        return updated;
      },
      unbindCollaboration: async (terminalId: string, input: {
        scopeId: string; sessionIncarnation: string;
      }): Promise<void> => {
        await db.deleteFrom("collaboration_terminal_bindings")
          .where("scope_id", "=", input.scopeId).where("terminal_id", "=", terminalId)
          .where("incarnation", "=", input.sessionIncarnation).execute();
      },
    },
    runtime: {
      input: async (input: {
        terminalId: string; scopeId: string; incarnation: string; data: string; revalidate(): Promise<void>;
      }): Promise<void> => serialized(input.terminalId, Buffer.byteLength(input.data), async () => {
        const current = await boundTab(input.scopeId, input.terminalId, input.incarnation);
        await input.revalidate();
        await runtime.writeInput(current.ref, input.data, current.tabIncarnation);
      }),
      paste: async (input: {
        terminalId: string; scopeId: string; incarnation: string; data: string; revalidate(): Promise<void>;
      }): Promise<void> => serialized(input.terminalId, Buffer.byteLength(input.data), async () => {
        const current = await boundTab(input.scopeId, input.terminalId, input.incarnation);
        await input.revalidate();
        await runtime.writeInput(current.ref, input.data, current.tabIncarnation);
      }),
      resize: async (): Promise<void> => { throw new CanonicalTerminalBridgeError(); },
      /** Spec 2710: taking control returns only after collaborator writes already admitted have landed. */
      drain: (input: { terminalId: string }): Promise<void> => drained(input.terminalId),
      stop: async (input: { terminalId: string; scopeId: string; incarnation: string }): Promise<void> => {
        const current = await boundTab(input.scopeId, input.terminalId, input.incarnation);
        await runtime.terminateTab(current.ref, current.tabIncarnation);
      },
    },
  };
}
