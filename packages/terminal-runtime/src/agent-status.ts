import type { TerminalEngine } from "@matrix-os/contracts/terminal-engine";
import {
  TerminalAgentWireFactsSchema, TerminalFolderPathSchema, TerminalFolderSampleSchema, TerminalSidebarBindingSchema,
  type HerdrImportTerminal, type TerminalAgentWireFacts, type TerminalSidebarBinding,
} from "@matrix-os/contracts/terminal-agent-status";
import { tabSessionName } from "./engine-routing-adapter.js";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { isAbsolute, join, relative } from "node:path";
import { terminalTabIncarnation } from "./incarnation.js";
import type { TerminalRef } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { workspaceRuntimeId } from "./user-systemd-workspace.js";

/** Herdr's status words: what a program reports about itself. */
export const TerminalAgentStatusWordSchema = z.enum(["idle", "working", "done", "blocked", "error"]);
export type TerminalAgentStatusWord = z.infer<typeof TerminalAgentStatusWordSchema>;

// A pane sees zellij's own session name: the logical `matrix-w-<hex>` in a plain
// runtime, or the physical `matrix-rt_<hash>` that customer VPSes run each workspace under.
const SESSION_NAME = /^matrix-(?:w-|rt_)[0-9a-f]{32}$/;
const LOGICAL_SESSION_NAME = /^matrix-w-[0-9a-f]{32}$/;
const PANE_NUMBER = /^[0-9]{1,9}$/;
const MAX_STATUS_FILE_BYTES = 4 * 1024;
const MAX_MESSAGE_CHARS = 200;
// Every live tab the runtime admits (MATRIX_TERMINAL_MAX_TABS_TOTAL is at most 10 000).
// An entry is under 2 KiB of JSON (200-character message), so a full list stays
// far below MAX_TERMINAL_RUNTIME_RESPONSE_FRAME_BYTES.
export const TERMINAL_AGENT_STATUS_MAX_ENTRIES = 10_000;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

const StatusFileSchema = z.object({
  version: z.literal(1),
  status: TerminalAgentStatusWordSchema,
  message: z.string().max(MAX_MESSAGE_CHARS * 4).optional(),
  reportedAt: z.iso.datetime({ offset: true }),
  source: z.enum(["reporter", "hook", "osc"]),
}).strict();

export interface TerminalAgentStatusEntry {
  ref: TerminalRef;
  status: TerminalAgentStatusWord;
  message?: string;
  /**
   * When the source reported it. Absent when the source gave no time (an
   * untimed herdr-core fact): never filled in with a read time, so repeated
   * reads of one fact can never look newer than a later send (D58).
   */
  reportedAt?: string;
  /** herdr-core's turn for the terminal: it goes up each time the program stops working. */
  turn?: number;
  source: "reporter" | "hook" | "osc";
}

export const TerminalAgentStatusEntrySchema = z.object({
  ref: z.object({ workspaceId: z.string(), tabId: z.string() }).strict(),
  status: TerminalAgentStatusWordSchema,
  message: z.string().max(MAX_MESSAGE_CHARS).optional(),
  reportedAt: z.string().max(64).optional(),
  turn: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  source: z.enum(["reporter", "hook", "osc"]),
}).strict();

function statusDirectory(homePath: string, sessionName: string): string {
  if (!SESSION_NAME.test(sessionName)) throw new Error("Invalid terminal session name");
  return join(homePath, "system", "terminal-status", sessionName);
}

/** Where the pane with zellij pane number `paneId` (`ZELLIJ_PANE_ID`) reports its status. */
export function terminalPaneStatusPath(homePath: string, sessionName: string, paneId: string): string {
  if (!PANE_NUMBER.test(paneId)) throw new Error("Invalid terminal pane id");
  return join(statusDirectory(homePath, sessionName), `terminal_${paneId}.json`);
}

function cleanMessage(message: string | undefined): string | undefined {
  const cleaned = message?.replace(CONTROL_CHARACTERS, "").trim().slice(0, MAX_MESSAGE_CHARS);
  return cleaned ? cleaned : undefined;
}

/** Atomically record a pane's status. Identity comes from zellij's pane environment. */
export async function writeTerminalPaneStatus(input: {
  homePath: string;
  sessionName: string;
  paneId: string;
  status: TerminalAgentStatusWord;
  message?: string;
  source: TerminalAgentStatusEntry["source"];
  now?: () => Date;
}): Promise<void> {
  const target = terminalPaneStatusPath(input.homePath, input.sessionName, input.paneId);
  const directory = statusDirectory(input.homePath, input.sessionName);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await lstat(directory)).isSymbolicLink()) throw new Error("Terminal status folder is a symlink");
  const message = cleanMessage(input.message);
  const body = JSON.stringify(StatusFileSchema.parse({
    version: 1,
    status: TerminalAgentStatusWordSchema.parse(input.status),
    ...(message ? { message } : {}),
    reportedAt: (input.now?.() ?? new Date()).toISOString(),
    source: input.source,
  }));
  const temporary = join(directory, `.${randomBytes(8).toString("hex")}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  let renamed = false;
  try {
    try {
      await handle.writeFile(body, "utf8");
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
    renamed = true;
  } finally {
    // Any failure after the exclusive create leaves no temporary file behind.
    if (!renamed) {
      await unlink(temporary).catch((cleanupError: unknown) => {
        console.warn("[terminal-runtime] status temp cleanup failed", cleanupError instanceof Error ? cleanupError.name : "unknown_error");
      });
    }
  }
}

/** Herdr status word for a normalized coding-agent hook event, if the event changes status. */
export function agentStatusForHookEvent(event: string): TerminalAgentStatusWord | undefined {
  switch (event) {
    case "session-started":
    case "session-ended":
      return "idle";
    case "turn-started":
    // A tool finished: the agent is working, including after a permission prompt was answered.
    case "action-updated":
      return "working";
    case "attention-requested":
      return "blocked";
    case "turn-completed":
      return "done";
    default:
      return undefined;
  }
}

interface StatusIndexTab {
  engine?: TerminalEngine | undefined;
  status: string;
  zellijPaneId: string | null;
  zellijTabName?: string;
  zellijPaneAssignedAt?: string | undefined;
}

interface StatusIndexStore {
  /** One consistent snapshot of all workspaces per refresh, not one read per workspace. */
  listRuntimeWorkspaces(): Promise<Array<{
    id: string;
    zellijSessionName: string;
    tabs: Record<string, StatusIndexTab>;
  }>>;
}

async function readStatusFile(path: string): Promise<z.infer<typeof StatusFileSchema> | undefined> {
  let stats;
  try {
    stats = await lstat(path);
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (!stats.isFile() || stats.size > MAX_STATUS_FILE_BYTES) return undefined;
  const raw = await readFile(path, "utf8");
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  const parsed = StatusFileSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Status of every live tab that has reported one, read from its pane's status file. */
/** A herdr-core status fact for one Matrix terminal (spec 2772 A3, E3). */
export interface HerdrStatusFact {
  status: string;
  message?: string;
  /** The core's own report time; null when it gave none (D58: never a read time). */
  reportedAt: string | null;
  turn?: number;
}

export interface HerdrAgentFact {
  facts: TerminalAgentWireFacts;
  parentPaneId?: string;
  binding?: { session: string; internalName: string; location?: Pick<HerdrImportTerminal, "space" | "tab"> };
  // Carried only inside the runtime; these are the labels and raw OS path on the same core record.
  directory?: { session: string; internalName: string; path: string };
}

export interface HerdrStatusSource {
  /** Status of the Matrix-labelled terminals in these herdr workspaces, keyed by the store's pane id (`terminal_<n>`). */
  statuses(sessionNames: readonly string[]): Promise<ReadonlyMap<string, HerdrStatusFact>>;
  /** Herdr-style agent facts of the same terminals (spec 2772 agent-status S1), keyed by pane id. */
  agentFacts?(sessionNames: readonly string[]): Promise<ReadonlyMap<string, HerdrAgentFact>>;
}

/** One live tab's agent facts (spec 2772 agent-status S1). */
export interface TerminalAgentFactsEntry {
  ref: TerminalRef;
  facts: TerminalAgentWireFacts;
  folder?: z.infer<typeof TerminalFolderSampleSchema> | undefined;
  sidebarBinding?: TerminalSidebarBinding;
}

export interface TerminalAgentFactsOptions { includeCwd?: boolean; includeSidebar?: boolean }

export const TerminalAgentFactsEntrySchema = z.object({
  ref: z.object({ workspaceId: z.string(), tabId: z.string() }).strict(),
  facts: TerminalAgentWireFactsSchema,
  folder: TerminalFolderSampleSchema.optional(),
  sidebarBinding: TerminalSidebarBindingSchema.optional(),
}).strict();

const HERDR_SESSION = /^matrix-h-[0-9a-f]{32}$/;

async function zellijStatus(homePath: string, session: string, tab: StatusIndexTab, strict: boolean) {
  if (!LOGICAL_SESSION_NAME.test(session) || tab.status === "exited" || tab.status === "failed" || !tab.zellijPaneId) return undefined;
  const pane = tab.zellijPaneId.slice("terminal_".length);
  let latest: z.infer<typeof StatusFileSchema> | undefined;
  for (const name of [session, `matrix-${workspaceRuntimeId(session)}`]) {
    try {
      const file = await readStatusFile(terminalPaneStatusPath(homePath, name, pane));
      if (file && (!latest || Date.parse(file.reportedAt) > Date.parse(latest.reportedAt))) latest = file;
    } catch (error) {
      if (strict) throw error;
      console.warn("[terminal-runtime] terminal status unreadable", error instanceof Error ? error.name : "unknown_error");
    }
  }
  // Pane numbers can be reused. Reports from an earlier program do not apply.
  const assignedAt = Date.parse(tab.zellijPaneAssignedAt ?? "");
  if (!latest || Date.parse(latest.reportedAt) < Math.floor(assignedAt / 1_000) * 1_000) return undefined;
  return latest;
}

export function createTerminalAgentStatusIndex(options: {
  homePath: string;
  store: StatusIndexStore;
  herdr?: HerdrStatusSource;
  /**
   * Herdr import (spec 2772 phase 3c): an adopted workspace's terminals live on the owner's own
   * core. Pane ids are only unique per core, so facts are read and looked up per source.
   */
  herdrFor?: (sessionName: string) => HerdrStatusSource | undefined;
}) {
  // A failed read (timeout, core restart) keeps the last facts, so a blocked
  // agent does not look idle for a moment. Ended tabs still drop out below.
  // One entry per core (the runtime's and at most 16 owner sessions).
  const lastHerdrFacts = new Map<HerdrStatusSource, ReadonlyMap<string, HerdrStatusFact>>();
  const sourceOf = (sessionName: string): HerdrStatusSource | undefined => options.herdrFor?.(sessionName) ?? options.herdr;
  return {
    /** The live tab whose primary pane is `ZELLIJ_PANE_ID` `paneId` in `sessionName`. */
    async resolvePane(sessionName: string, paneId: string): Promise<TerminalRef | undefined> {
      if (!SESSION_NAME.test(sessionName) || !PANE_NUMBER.test(paneId)) return undefined;
      for (const workspace of await options.store.listRuntimeWorkspaces()) {
        const workspaceId = workspace.id;
        for (const [tabId, tab] of Object.entries(workspace.tabs)) {
          const logical = tabSessionName(workspace, tab);
          if (!LOGICAL_SESSION_NAME.test(logical) || (logical !== sessionName
            && `matrix-${workspaceRuntimeId(logical)}` !== sessionName)) continue;
          if (tab.zellijPaneId === `terminal_${paneId}` && tab.status !== "exited" && tab.status !== "failed") {
            return { workspaceId, tabId };
          }
        }
      }
      return undefined;
    },

    zellijStatus: (session: string, tab: StatusIndexTab) => zellijStatus(options.homePath, session, tab, true),

    /**
     * Agent facts of every live herdr tab: one bounded list per herdr workspace.
     * A failed read throws, so the gateway keeps its last facts. Zellij tabs have
     * none; their status still comes from `list`.
     */
    async agentFacts({ includeCwd, includeSidebar }: TerminalAgentFactsOptions = {}): Promise<TerminalAgentFactsEntry[]> {
      const tabs: Array<{ ref: TerminalRef; paneId: string; source: HerdrStatusSource; session: string; internalName?: string }> = [];
      const sessionsBySource = new Map<HerdrStatusSource, Set<string>>();
      for (const workspace of await options.store.listRuntimeWorkspaces()) {
        for (const [tabId, tab] of Object.entries(workspace.tabs)) {
          const session = tabSessionName(workspace, tab);
          if (!HERDR_SESSION.test(session) || tab.status === "exited" || tab.status === "failed" || !tab.zellijPaneId) continue;
          const source = sourceOf(session);
          if (!source?.agentFacts) continue;
          let sessions = sessionsBySource.get(source);
          if (!sessions) { sessions = new Set(); sessionsBySource.set(source, sessions); }
          sessions.add(session);
          tabs.push({
            ref: { workspaceId: workspace.id, tabId }, paneId: tab.zellijPaneId, source, session,
            ...(tab.zellijTabName ? { internalName: tab.zellijTabName } : {}),
          });
        }
      }
      if (tabs.length === 0) return [];
      const factsBySource = new Map<HerdrStatusSource, ReadonlyMap<string, HerdrAgentFact>>();
      for (const [source, sessions] of sessionsBySource) factsBySource.set(source, await source.agentFacts!([...sessions]));
      // Parents are terminals on the same core: pane ids are looked up per source.
      const keyByPane = new Map<HerdrStatusSource, Map<string, string>>();
      const verifiedByPane = new Map<HerdrStatusSource, Map<string, NonNullable<TerminalSidebarBinding["parent"]>>>();
      for (const { ref, paneId, source, session, internalName } of tabs) {
        let panes = keyByPane.get(source);
        if (!panes) { panes = new Map(); keyByPane.set(source, panes); }
        const key = `${ref.workspaceId}:${ref.tabId}`;
        panes.set(paneId, key);
        const binding = factsBySource.get(source)?.get(paneId)?.binding;
        if (!includeSidebar || !internalName || binding?.session !== session || binding.internalName !== internalName) continue;
        let verified = verifiedByPane.get(source);
        if (!verified) { verified = new Map(); verifiedByPane.set(source, verified); }
        verified.set(paneId, { key, incarnation: terminalTabIncarnation({ zellijTabName: internalName }) });
      }
      const entries: TerminalAgentFactsEntry[] = [];
      for (const { ref, paneId, source, session, internalName } of tabs) {
        if (entries.length >= TERMINAL_AGENT_STATUS_MAX_ENTRIES) break;
        const fact = factsBySource.get(source)?.get(paneId);
        if (!fact) continue;
        const parentKey = fact.parentPaneId ? keyByPane.get(source)?.get(fact.parentPaneId) : undefined;
        const directory = fact.directory;
        const path = includeCwd && internalName && directory?.internalName === internalName && directory.session === session
          && isAbsolute(directory.path) && !directory.path.endsWith(" (deleted)")
          ? TerminalFolderPathSchema.safeParse(relative(options.homePath, directory.path)).data
          : undefined;
        const folder = path !== undefined && internalName
          ? { cwd: path, incarnation: terminalTabIncarnation({ zellijTabName: internalName }) }
          : undefined;
        const verified = verifiedByPane.get(source);
        const bound = verified?.get(paneId);
        const parent = fact.parentPaneId !== paneId && fact.parentPaneId ? verified?.get(fact.parentPaneId) : undefined;
        const location = fact.binding?.location;
        const sidebarBinding = bound?.key === `${ref.workspaceId}:${ref.tabId}` ? {
          incarnation: bound.incarnation,
          paneId,
          ...(parent ? { parent } : {}),
          ...(location?.space ? { space: location.space } : {}),
          ...(location?.tab ? { tab: location.tab } : {}),
        } : undefined;
        entries.push({ ref, facts: { ...fact.facts, ...(parentKey ? { parentKey } : {}) }, ...(folder ? { folder } : {}),
          ...(sidebarBinding ? { sidebarBinding } : {}) });
      }
      return entries;
    },

    async list(): Promise<TerminalAgentStatusEntry[]> {
      const entries: TerminalAgentStatusEntry[] = [];
      // herdr reports status as facts: one bounded list call per herdr workspace, no status files.
      const herdrFactsBySource = new Map<HerdrStatusSource, ReadonlyMap<string, HerdrStatusFact>>();
      const workspaces = (await options.store.listRuntimeWorkspaces()).flatMap((workspace) => {
        const tabs = Object.entries(workspace.tabs);
        const groups = Map.groupBy(tabs, ([, tab]) => tabSessionName(workspace, tab));
        return [...groups].map(([zellijSessionName, members]) => ({
          ...workspace, zellijSessionName, tabs: Object.fromEntries(members),
        }));
      });
      const herdrSessions = workspaces.map((workspace) => workspace.zellijSessionName)
        .filter((sessionName) => HERDR_SESSION.test(sessionName));
      const factsFor = async (source: HerdrStatusSource): Promise<ReadonlyMap<string, HerdrStatusFact>> => {
        const known = herdrFactsBySource.get(source);
        if (known) return known;
        let facts: ReadonlyMap<string, HerdrStatusFact>;
        try {
          facts = await source.statuses(herdrSessions.filter((sessionName) => sourceOf(sessionName) === source));
          lastHerdrFacts.set(source, facts);
        } catch (error: unknown) {
          console.warn("[terminal-runtime] herdr status unavailable", error instanceof Error ? error.name : "unknown_error");
          facts = lastHerdrFacts.get(source) ?? new Map();
        }
        herdrFactsBySource.set(source, facts);
        return facts;
      };
      for (const workspace of workspaces) {
        const workspaceId = workspace.id;
        if (HERDR_SESSION.test(workspace.zellijSessionName)) {
          const source = sourceOf(workspace.zellijSessionName);
          if (!source) continue;
          const herdrFacts = await factsFor(source);
          for (const [tabId, tab] of Object.entries(workspace.tabs)) {
            if (entries.length >= TERMINAL_AGENT_STATUS_MAX_ENTRIES) return entries;
            if (tab.status === "exited" || tab.status === "failed" || !tab.zellijPaneId) continue;
            const fact = herdrFacts.get(tab.zellijPaneId);
            const status = TerminalAgentStatusWordSchema.safeParse(fact?.status);
            if (!fact || !status.success) continue;
            const message = cleanMessage(fact.message);
            entries.push({
              ref: { workspaceId, tabId },
              status: status.data,
              ...(message ? { message } : {}),
              ...(fact.reportedAt ? { reportedAt: fact.reportedAt } : {}),
              ...(fact.turn !== undefined ? { turn: fact.turn } : {}),
              source: "osc",
            });
          }
          continue;
        }
        for (const [tabId, tab] of Object.entries(workspace.tabs)) {
          if (entries.length >= TERMINAL_AGENT_STATUS_MAX_ENTRIES) return entries;
          const file = await zellijStatus(options.homePath, workspace.zellijSessionName, tab, false);
          if (!file) continue;
          const message = cleanMessage(file.message);
          entries.push({
            ref: { workspaceId, tabId },
            status: file.status,
            ...(message ? { message } : {}),
            reportedAt: new Date(file.reportedAt).toISOString(),
            source: file.source,
          });
        }
      }
      return entries;
    },
  };
}

export type TerminalAgentStatusIndex = ReturnType<typeof createTerminalAgentStatusIndex>;
