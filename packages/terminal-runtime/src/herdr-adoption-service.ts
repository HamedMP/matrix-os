import { randomBytes } from "node:crypto";
import type { TerminalTab, TerminalWorkspace } from "@matrix-os/contracts";
import type { HerdrImportTerminal } from "@matrix-os/contracts/terminal-agent-status";
import { TerminalRuntimeError } from "./errors.js";
import { labelHerdrAdoption, planHerdrAdoption, unlabelHerdrTerminals, type HerdrAdoptionPlan } from "./herdr-adoption.js";
import { herdrAddressFromPaneId, herdrPaneId } from "./herdr-labels.js";
import type { ZellijRuntimeAdapter } from "./runtime.js";
import type { TerminalWorkspaceStore } from "./workspace-store.js";

/**
 * Herdr import, phase 3c (spec 2772 herdr-import.md): adopt a Herdr space of the owner's own
 * session in place, and route its workspace to that session's core. Labels go first, then the
 * tab records; a failed record removes the labels again. Un-adopt removes labels and records
 * and never ends a program.
 */
const SESSION = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MATRIX_SESSION = /^matrix(?:-|$)/;
const MAX_SESSIONS = 16;

type Call = (method: string, params: { terminal: string; labels: Record<string, string> }) => Promise<unknown>;

export function createHerdrAdoptionService<A extends ZellijRuntimeAdapter = ZellijRuntimeAdapter>(options: {
  store: TerminalWorkspaceStore;
  /** The owner session's live terminals, as the phase 1 import list reads them. */
  list: (session: string) => Promise<readonly HerdrImportTerminal[]>;
  /** A `terminal.label` caller on that session's core. */
  call: (session: string) => Call;
  /** The runtime adapter on that session's core (unmanaged: never started by Matrix). */
  makeAdapter: (session: string) => A;
  /** `MATRIX_HERDR_IMPORT_SESSIONS`: only these sessions may be adopted. Default: every owner session. */
  allowSession?: (session: string) => boolean;
}) {
  const bySession = new Map<string, A>();
  // One adopt/un-adopt at a time per owner session: plan, core labels and store change are one step.
  const locks = new Map<string, Promise<unknown>>();
  const serialized = <T>(session: string, work: () => Promise<T>): Promise<T> => {
    const previous = locks.get(session) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    const settled = next.finally(() => { if (locks.get(session) === settled) locks.delete(session); });
    locks.set(session, settled);
    return next;
  };
  const byWorkspaceSession = new Map<string, A>();

  const adapterFor = (session: string): A => {
    let adapter = bySession.get(session);
    if (!adapter) {
      if (bySession.size >= MAX_SESSIONS) throw new TerminalRuntimeError("capacity");
      adapter = options.makeAdapter(session);
      bySession.set(session, adapter);
    }
    return adapter;
  };

  const route = async (workspaceId: string): Promise<string> => {
    const runtime = await options.store.getRuntimeWorkspace(workspaceId);
    if (!runtime || runtime.scope !== "herdr") throw new TerminalRuntimeError("not_found");
    byWorkspaceSession.set(runtime.zellijSessionName, adapterFor(runtime.herdrSession));
    return runtime.zellijSessionName;
  };

  return {
    /** For the engine router: the adapter of an adopted workspace's own core. */
    herdrFor(workspaceSessionName: string): A | undefined {
      return byWorkspaceSession.get(workspaceSessionName);
    },

    /** At startup: route every adopted workspace the store remembers. */
    async restore(): Promise<void> {
      for (const workspace of await options.store.listRuntimeWorkspaces()) {
        if (workspace.scope === "herdr") byWorkspaceSession.set(workspace.zellijSessionName, adapterFor(workspace.herdrSession));
      }
    },

    async adopt(input: { session: string; spaceId: string; exclude: readonly string[] }): Promise<{
      workspace: TerminalWorkspace; tabs: TerminalTab[]; skipped: HerdrAdoptionPlan["skipped"];
    }> {
      if (!SESSION.test(input.session) || MATRIX_SESSION.test(input.session)) throw new TerminalRuntimeError("invalid_request");
      if (options.allowSession && !options.allowSession(input.session)) throw new TerminalRuntimeError("not_found");
      return serialized(input.session, () => adoptNow(input));
    },

    /** Removes Matrix's labels and tab records; the programs keep running in Herdr. */
    async unadopt(input: { workspaceId: string; tabIds?: readonly string[] }): Promise<{ released: string[]; failed: string[] }> {
      const runtime = await options.store.getRuntimeWorkspace(input.workspaceId);
      if (!runtime || runtime.scope !== "herdr") throw new TerminalRuntimeError("not_found");
      return serialized(runtime.herdrSession, () => unadoptNow(input));
    },
  };

  async function adoptNow(input: { session: string; spaceId: string; exclude: readonly string[] }): Promise<{
    workspace: TerminalWorkspace; tabs: TerminalTab[]; skipped: HerdrAdoptionPlan["skipped"];
  }> {
      const terminals = await options.list(input.session);
      const plan = planHerdrAdoption({
        session: input.session, spaceId: input.spaceId, exclude: input.exclude, terminals,
        newInternalName: () => `matrix-tab-${randomBytes(16).toString("hex")}`,
      });
      if (!plan.space) throw new TerminalRuntimeError("not_found");
      const workspace = await options.store.adoptHerdrWorkspace({ herdrSession: input.session, herdrSpace: plan.space });
      const workspaceSessionName = await route(workspace.id);
      // Revalidate against the store: a terminal that already has a tab here is adopted,
      // whatever a list read before the last adopt still says.
      const held = await options.store.getRuntimeWorkspace(workspace.id);
      const heldPanes = new Set(Object.values(held?.tabs ?? {}).map((tab) => tab.zellijPaneId));
      plan.adopt = plan.adopt.filter((entry) => {
        if (!heldPanes.has(herdrPaneId(entry.address) ?? "")) return true;
        plan.skipped.push({ address: entry.address, reason: "adopted" });
        return false;
      });
      if (plan.adopt.length === 0) return { workspace, tabs: [], skipped: plan.skipped };
      const call = options.call(input.session);
      const labelled = await labelHerdrAdoption({ call, session: input.session, workspaceSessionName, plan });
      let tabs: TerminalTab[];
      try {
        tabs = await options.store.adoptHerdrTabs(workspace.id, labelled.map((entry) => ({
          internalName: entry.internalName, address: entry.address, name: entry.title ?? entry.name, cwd: entry.cwd, herdrTab: entry.tab,
        })));
      } catch (error: unknown) {
        // Records failed: take the labels back so the session looks as it did.
        await unlabelHerdrTerminals({ call, addresses: labelled.map((entry) => entry.address) });
        throw error;
      }
      const refreshed = (await options.store.listWorkspaces()).find((candidate) => candidate.id === workspace.id) ?? workspace;
      return { workspace: refreshed, tabs, skipped: plan.skipped };
  }

  async function unadoptNow(input: { workspaceId: string; tabIds?: readonly string[] }): Promise<{ released: string[]; failed: string[] }> {
      const runtime = await options.store.getRuntimeWorkspace(input.workspaceId);
      if (!runtime || runtime.scope !== "herdr") throw new TerminalRuntimeError("not_found");
      const wanted = input.tabIds ? new Set(input.tabIds) : null;
      const tabs = Object.values(runtime.tabs).filter((tab) => !wanted || wanted.has(tab.id));
      const call = options.call(runtime.herdrSession);
      const released: string[] = [];
      const failed: string[] = [];
      for (const tab of tabs) {
        const address = tab.zellijPaneId ? herdrAddressFromPaneId(tab.zellijPaneId) : undefined;
        if (address) {
          const result = await unlabelHerdrTerminals({ call, addresses: [address] });
          if (result.failed.length > 0) { failed.push(tab.id); continue; }
        }
        await options.store.removeTab({ workspaceId: runtime.id, tabId: tab.id });
        released.push(tab.id);
      }
      // The space's last tab released: its adopted workspace goes too, so nothing empty lingers.
      const remaining = await options.store.getRuntimeWorkspace(runtime.id);
      if (remaining && remaining.scope === "herdr" && Object.keys(remaining.tabs).length === 0) {
        await options.store.removeWorkspace(runtime.id);
        byWorkspaceSession.delete(remaining.zellijSessionName);
      }
      return { released, failed };
  }
}
