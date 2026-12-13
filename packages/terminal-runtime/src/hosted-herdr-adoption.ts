import { createHash, randomBytes } from "node:crypto";
import { z } from "zod/v4";
import { SafeDisplayStringSchema, type TerminalRef } from "@matrix-os/contracts";
import { TerminalRuntimeError } from "./errors.js";
import {
  createHostedHerdrRegistry, HostedHerdrAdmitSchema, HostedHerdrAuthoritySchema,
  HostedHerdrIdentitySchema, type HostedHerdrAuthority, type HostedHerdrRecord, type HostedHerdrRow, type HostedHerdrCandidate,
} from "./hosted-herdr-registry.js";
import { createHostedHerdrSource, HerdrPhysicalPaneSchema, HostedHerdrSessionSchema, requireHerdrBirth } from "./hosted-herdr-source.js";
import { createTerminalOutputHandoff } from "./output-handoff.js";

const MAX_VIEWERS = 32;
const MAX_PENDING_ADMISSIONS = 16;
const ATTACH_REPLY = z.object({ terminal: z.unknown() });
const INVENTORY = z.object({ terminals: z.array(z.unknown()).max(1_024) });
type Pane = z.infer<typeof HerdrPhysicalPaneSchema>;

function nativeGroups(pane: Pane) {
  const parts = pane.labels.where?.split(" / ");
  const [spaceName, tabName] = parts?.length === 2 ? parts : [];
  return {
    space: { id: pane.labels["herdr.space"], name: SafeDisplayStringSchema.safeParse(spaceName).data ?? null },
    tab: { id: pane.labels["herdr.tab"], name: SafeDisplayStringSchema.safeParse(tabName).data ?? null },
  };
}

function candidateProof(authority: HostedHerdrAuthority, session: string, coreId: string, pane: Pane) {
  return createHash("sha256").update(JSON.stringify([
    "hosted-herdr-adopt-v1", authority.ownerId, authority.runtimeId, session, coreId,
    pane.address, pane.created_ms, pane.labels["herdr.space"], pane.labels["herdr.tab"],
  ])).digest("hex");
}

const Agent = z.enum(["claude", "codex", "hermes", "opencode", "pi", "antigravity"]);
type Agent = z.infer<typeof Agent>;

function agentFor(name: string | undefined): Agent | undefined {
  const lower = name?.toLowerCase();
  return Agent.safeParse(lower === "agy" ? "antigravity" : lower === "claude-code" ? "claude" : lower).data;
}

function identity(record: HostedHerdrRecord) {
  return { ref: record.ref, incarnation: record.incarnation };
}

function birth(record: Pick<HostedHerdrRecord, "address" | "createdAtMs">) {
  return { address: record.address, created_ms: record.createdAtMs };
}

function sameAuthority(left: HostedHerdrAuthority, right: HostedHerdrAuthority) {
  return left.ownerId === right.ownerId && left.runtimeId === right.runtimeId;
}

function sameRef(left: TerminalRef, right: TerminalRef) {
  return left.workspaceId === right.workspaceId && left.tabId === right.tabId;
}

function toRow(record: HostedHerdrRecord, pane: Pane): HostedHerdrRow {
  const agent = agentFor(pane.foreground?.name);
  const report = pane.status && pane.status_ms && pane.status_ms >= pane.created_ms
    && agent && agentFor(pane.status.app) === agent ? pane.status : undefined;
  return {
    ...identity(record), admittedAt: record.admittedAt, session: record.session, address: record.address,
    ...nativeGroups(pane),
    ...(pane.foreground ? { foreground: { name: pane.foreground.name, ...(agent ? { agent } : {}) } } : {}),
    ...(report ? { agentStatus: report.state } : {}),
    ...(report?.title ? { agentSessionTitle: report.title } : {}),
  };
}

/** Runtime-owned canonical admissions into existing, same-host Herdr panes. */
export function createHostedHerdrAdoption(options: {
  homePath: string;
  runtimeDir: string;
  sessions: readonly string[];
  uid: number;
}) {
  const sessions = [...new Set(options.sessions.filter((value) => HostedHerdrSessionSchema.safeParse(value).success))].slice(0, 8);
  const open = createHostedHerdrSource({ ...options, sessions });
  const registry = createHostedHerdrRegistry(options.homePath, options.uid);
  const viewers = new Set<{ authority: HostedHerdrAuthority; ref: TerminalRef; retire(): void }>();
  let closed = false;
  let pendingAdmissions = 0;
  let pendingInventories = 0;

  const authorityMatches = (record: HostedHerdrRecord, authority: HostedHerdrAuthority) =>
    sameAuthority(record.authority, authority);

  async function assertCurrent(physical: Awaited<ReturnType<typeof open>>, coreId: string) {
    if (closed || await physical.coreId() !== coreId) throw new TerminalRuntimeError("not_found");
    await physical.verifyEndpoint();
    if (closed) throw new TerminalRuntimeError("unavailable");
  }

  async function inventory<T>(
    selected: readonly string[],
    project: (session: string, coreId: string, panes: Pane[]) => T[],
    preparePublication?: () => Promise<(row: T) => boolean>,
  ) {
    if (closed) return [];
    if (pendingInventories >= 4) throw new TerminalRuntimeError("capacity");
    pendingInventories++;
    try {
      const completed = await Promise.all(selected.map(async (session) => {
        let physical: Awaited<ReturnType<typeof open>> | undefined;
        try {
          physical = await open(session);
          const coreId = await physical.coreId();
          const response = INVENTORY.parse(await physical.core.call("terminal.list", { all: false }));
          const live = response.terminals.flatMap((raw) => HerdrPhysicalPaneSchema.safeParse(raw).data ?? []);
          const addresses = new Set(live.map((pane) => pane.address));
          if (addresses.size !== live.length) throw new TerminalRuntimeError("unavailable");
          await assertCurrent(physical, coreId);
          return { rows: project(session, coreId, live), physical };
        } catch (error: unknown) {
          physical?.core.close();
          console.warn("[terminal-runtime] adopted Herdr source unavailable", error instanceof Error ? error.name : "unknown_error");
          return null;
        }
      }));
      try {
        // Keep each exact connection through the registry queue, then verify its
        // endpoint again before the eligible rows can leave the runtime.
        const eligible = await preparePublication?.();
        const final = await Promise.all(completed.map(async (result) => {
          if (!result || closed) return [];
          try {
            await result.physical.verifyEndpoint();
            return eligible ? result.rows.filter(eligible) : result.rows;
          } catch (error: unknown) {
            console.warn("[terminal-runtime] adopted Herdr source retired", error instanceof Error ? error.name : "unknown_error");
            return [];
          }
        }));
        return closed ? [] : final.flat();
      } finally { for (const result of completed) result?.physical.core.close(); }
    } finally { pendingInventories--; }
  }

  return {
    async discover(authority: HostedHerdrAuthority): Promise<HostedHerdrCandidate[]> {
      return (await inventory(sessions, (session, coreId, panes) => panes.map((pane) => ({
        session, address: pane.address, createdAtMs: pane.created_ms,
        ...nativeGroups(pane), proof: candidateProof(authority, session, coreId, pane),
      })))).slice(0, 256);
    },
    async adopt(authority: HostedHerdrAuthority, input: z.infer<typeof HostedHerdrAdmitSchema>) {
      HostedHerdrAuthoritySchema.parse(authority);
      HostedHerdrAdmitSchema.parse(input);
      if (closed || pendingAdmissions >= MAX_PENDING_ADMISSIONS) throw new TerminalRuntimeError("unavailable");
      pendingAdmissions++;
      try {
        return await registry.update(async (entries) => {
          if (closed) throw new TerminalRuntimeError("unavailable");
          const physical = await open(input.session);
          try {
            const coreId = await physical.coreId();
            const pane = HerdrPhysicalPaneSchema.parse(await physical.core.call("terminal.get", { terminal: input.address }));
            requireHerdrBirth(pane, birth(input));
            await assertCurrent(physical, coreId);
            if (candidateProof(authority, input.session, coreId, pane) !== input.proof) throw new TerminalRuntimeError("not_found");
            const sameAddress = (entry: HostedHerdrRecord) => authorityMatches(entry, authority)
              && entry.session === input.session && entry.address === input.address;
            const spaceId = pane.labels["herdr.space"];
            const tabId = pane.labels["herdr.tab"];
            const current = entries.find((entry) => sameAddress(entry) && entry.coreId === coreId
              && entry.createdAtMs === input.createdAtMs && entry.spaceId === spaceId && entry.tabId === tabId);
            if (current) return { entries, result: identity(current) };
            const workspace = entries.find((entry) => authorityMatches(entry, authority)
              && entry.session === input.session && entry.coreId === coreId && entry.spaceId === spaceId);
            const record: HostedHerdrRecord = {
              session: input.session, address: input.address, createdAtMs: input.createdAtMs,
              authority, coreId, spaceId, tabId,
              admittedAt: new Date().toISOString(),
              ref: { workspaceId: workspace?.ref.workspaceId ?? `tws_4845524452414450${randomBytes(8).toString("hex")}`,
                tabId: `tt_${randomBytes(16).toString("hex")}` },
              incarnation: `ti_${randomBytes(16).toString("hex")}`,
            };
            const retired = entries.filter(sameAddress);
            for (const viewer of viewers) {
              if (authorityMatches(record, viewer.authority) && retired.some((entry) => sameRef(entry.ref, viewer.ref))) viewer.retire();
            }
            return { entries: [...entries.filter((entry) => !sameAddress(entry)), record], result: identity(record) };
          } finally { physical.core.close(); }
        });
      } finally { pendingAdmissions--; }
    },

    async list(authority: HostedHerdrAuthority): Promise<HostedHerdrRow[]> {
      if (closed) return [];
      const entries = (await registry.read()).filter((entry) => authorityMatches(entry, authority));
      const selected = [...new Set(entries.map(({ session }) => session))];
      return inventory(selected, (session, coreId, panes) => {
        const byAddress = new Map(panes.map((pane) => [pane.address, pane]));
        return entries.filter((entry) => entry.session === session && entry.coreId === coreId).flatMap((entry) => {
          const pane = byAddress.get(entry.address);
          if (!pane || pane.created_ms !== entry.createdAtMs
            || pane.labels["herdr.space"] !== entry.spaceId || pane.labels["herdr.tab"] !== entry.tabId) return [];
          return [toRow(entry, pane)];
        });
      }, async () => {
        const current = await registry.readAfterUpdates();
        return (row) => current.some((entry) =>
          authorityMatches(entry, authority) && entry.incarnation === row.incarnation && sameRef(entry.ref, row.ref));
      });
    },

    async attach(
      authority: HostedHerdrAuthority, ref: TerminalRef, incarnation: string, size: { cols: number; rows: number },
      handlers: { onData(data: Buffer): void; onClose(): void }, observe = false,
    ) {
      HostedHerdrIdentitySchema.parse({ ref, incarnation });
      if (closed || viewers.size >= MAX_VIEWERS) throw new TerminalRuntimeError("unavailable");
      let retired = false;
      let admitted = false;
      let physical: Awaited<ReturnType<typeof open>> | undefined;
      let monitor: ReturnType<typeof setTimeout> | undefined;
      const output = createTerminalOutputHandoff((data) => handlers.onData(Buffer.from(data)));
      const viewer = { authority, ref, retire() {
        if (retired) return;
        retired = true;
        clearTimeout(monitor);
        viewers.delete(viewer);
        output.dispose();
        physical?.core.close();
        if (admitted) handlers.onClose();
      } };
      const requireViewer = () => {
        if (closed || retired) throw new TerminalRuntimeError("unavailable");
      };
      viewers.add(viewer);
      try {
        const entry = (await registry.readAfterUpdates()).find((record) =>
          sameRef(ref, record.ref) && incarnation === record.incarnation && authorityMatches(record, authority));
        if (!entry) throw new TerminalRuntimeError("not_found");
        requireViewer();
        const source = physical = await open(entry.session);
        source.core.onDisconnect(viewer.retire);
        requireViewer();
        await assertCurrent(source, entry.coreId);
        const checkPane = (raw: unknown) => {
          requireHerdrBirth(raw, birth(entry));
          const pane = HerdrPhysicalPaneSchema.parse(raw);
          if (pane.labels["herdr.space"] !== entry.spaceId || pane.labels["herdr.tab"] !== entry.tabId) {
            throw new TerminalRuntimeError("not_found");
          }
        };
        checkPane(await source.core.call("terminal.get", { terminal: entry.address }));
        await source.verifyEndpoint();
        requireViewer();
        const stream = await source.core.attach({ terminal: entry.address, ...size, observe }, {
          onData(data, consumed) {
            if (retired) return;
            try { output.write(data); consumed(); }
            catch (error: unknown) {
              console.warn("[terminal-runtime] adopted Herdr output retired", error instanceof Error ? error.name : "unknown_error");
              viewer.retire();
            }
          },
          onClose: viewer.retire,
        }, (reply) => checkPane(ATTACH_REPLY.parse(reply).terminal));
        await assertCurrent(source, entry.coreId);
        requireViewer();
        output.flush();
        requireViewer();
        // A replaced socket pathname can coexist with the old open connection.
        // Retire that old viewer even when it has no traffic.
        const watch = () => {
          monitor = setTimeout(() => {
            void source.verifyEndpoint().then(() => { if (!retired) watch(); }, viewer.retire);
          }, 1_000);
          monitor.unref();
        };
        watch();
        admitted = true;
        const checkedMutation = async (send: () => void) => {
          requireViewer();
          if (observe) throw new TerminalRuntimeError("invalid_request");
          try { await source.verifyEndpoint(); }
          catch (error: unknown) { viewer.retire(); throw error; }
          requireViewer();
          send();
        };
        return {
          write: (data: Buffer) => checkedMutation(() => stream.write(data)),
          resize: (next: { cols: number; rows: number }) => checkedMutation(() => stream.resize(next.cols, next.rows)),
          close: viewer.retire,
        };
      } catch (error: unknown) {
        viewer.retire();
        physical?.core.close();
        throw error;
      }
    },

    async release(authority: HostedHerdrAuthority, ref: TerminalRef, incarnation: string) {
      return registry.update(async (entries) => {
        if (closed) throw new TerminalRuntimeError("unavailable");
        const match = entries.find((entry) => sameRef(entry.ref, ref) && authorityMatches(entry, authority));
        if (!match || match.incarnation !== incarnation) throw new TerminalRuntimeError("not_found");
        // Close before publishing the durable release. A failed write may be
        // retried and an existing admission may be reopened after verification.
        for (const viewer of viewers) {
          if (sameRef(viewer.ref, ref) && sameAuthority(viewer.authority, authority)) viewer.retire();
        }
        return { entries: entries.filter((entry) => entry !== match), result: undefined };
      });
    },

    close() {
      closed = true;
      for (const viewer of viewers) viewer.retire();
    },
  };
}

export type HostedHerdrAdoption = ReturnType<typeof createHostedHerdrAdoption>;
