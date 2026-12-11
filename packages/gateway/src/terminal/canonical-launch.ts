import { enqueueHostedLaunchRepo, type HostedLaunchRepoRecorder } from "@matrix-os/terminal-runtime";
import { TerminalHostLaunchSchema } from "./host-descriptor.js";
import type { PreparedWorkspaceTerminalLaunch } from "./workspace-launch.js";
import { agentLaunchTerminalCommand } from "../coding-agents/agent-launch-environment.js";
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { TerminalNativeHostRefSchema, TerminalTabSchema, TerminalTabIdSchema, TerminalWorkspaceIdSchema, type TerminalRef, type TerminalTab } from "@matrix-os/contracts";
import { TerminalRuntimeError, TerminalWorkspaceStore } from "@matrix-os/terminal-runtime";
import { boundedOperation } from "../bounded-operation.js";
import { SAFE_PRINCIPAL_USER_ID, type RequestPrincipal } from "../request-principal.js";
import type { RoutineCliRuntime } from "../bots/routine-cli-runtime.js";
import type { RoutineSourcePolicy, RoutineSourceProducer } from "../bots/routine-action-source-registry.js";
import type { TerminalWorkspaceRouteRuntime } from "../shell/workspace-routes.js";
import { createTerminalRoutineSource } from "./routine-source.js";
import { terminalUnavailable } from "./host-channel.js";
import { TerminalHostStartError, type createTerminalHostService } from "./host-service.js";
import type { RetainedTerminalStartup, TerminalSourcePort } from "./retained-binding.js";
import { terminalNativeOrdinaryCommand, TerminalManagedLaunchSchema, type TerminalManagedLaunch, type createTerminalNativeLauncher } from "./native-launch.js";
import { claudeNativeSessionFacts, type TerminalNativeSessionFacts, type TerminalNativeSessionFactsReader } from "./native-session-facts.js";
import type { TerminalNativeSessionObservation } from "../coding-agents/terminal-launch-protocol.mjs";
import type { readLinuxProcess } from "./process-identity.js";
import type {
  TerminalCredentialEnvironment, TerminalCredentialLaunchResult, TerminalCredentialLifetime, TerminalTabCredentials,
} from "../terminal-agent/tab-credential.js";

type StartHost = ReturnType<typeof createTerminalHostService>["start"];
type HostStartResult = Awaited<ReturnType<StartHost>>;
type HostStartInput = Parameters<StartHost>[0];

export interface CanonicalTerminalLaunchInput { tabId?: string; name: string; cwd: string; managedLaunch: TerminalManagedLaunch }
export interface CanonicalTerminalLaunch {
  launch(principal: RequestPrincipal, workspaceId: string, input: CanonicalTerminalLaunchInput): Promise<TerminalTab>;
  launchPrepared(input: PreparedWorkspaceTerminalLaunch): Promise<TerminalTab>;
  fence(ref: TerminalRef, expectedIncarnation?: string): void;
  fenceWorkspace(workspaceId: string): void;
  available(ref: TerminalRef): Promise<boolean>;
  readNativeSession: TerminalNativeSessionFactsReader;
  readNativeSessionForSidebar: TerminalNativeSessionFactsReader;
  nativeSidebarTopicCandidates(ownerId: string, computerId: string): Array<TerminalRef & { incarnation: string }>;
  close(): Promise<void>;
}
/** Authenticated Gateway composition only. Public UDS/descriptor/restore data never calls this factory. */
export function createCanonicalTerminalLaunch(options: {
  runtime: Pick<TerminalWorkspaceRouteRuntime, "listWorkspaces" | "createTab" | "prepareNativeTab" | "completeNativeTab">;
  host?: {
    start: StartHost;
    /** The environment must reach the native process through a private launch channel. */
    startWithEnvironment?(input: HostStartInput, env: TerminalCredentialEnvironment): Promise<HostStartResult & { lifetime: TerminalCredentialLifetime }>;
  };
  credentials?: TerminalTabCredentials;
  launcher: Pick<ReturnType<typeof createTerminalNativeLauncher>, "build"> &
    Partial<Pick<ReturnType<typeof createTerminalNativeLauncher>, "buildObservedClaude">>;
  homePath: string; generation: string; computerId: string; ownerIds: readonly string[];
  routines?: { runtime: Pick<RoutineCliRuntime, "register">; binPath: string; endpoint: string;
    isShared(ref: TerminalRef, incarnation: string, trx?: Parameters<RoutineSourceProducer["validateWithin"]>[1]): Promise<boolean> };
  readProcess?: typeof readLinuxProcess;
  launchRepo?: HostedLaunchRepoRecorder;
}): CanonicalTerminalLaunch {
  type Entry = { ref: TerminalRef; incarnation: string; end(): void; close(): Promise<void>; current(): Promise<boolean>;
    readNativeSession: TerminalNativeSessionFactsReader; readNativeSessionForSidebar: TerminalNativeSessionFactsReader;
    canReadSidebarTopic(ownerId: string): boolean };
  const entries = new Map<string, Entry>(); // <=32 private proofs; eviction on end, expiry and shutdown. Never caps I/O sessions.
  const pending = new Map<string, { digest: string; work: Promise<TerminalTab> }>(); // <=64 admissions, removed on settlement.
  let closed = false;
  const canonicalStore = new TerminalWorkspaceStore({ homePath: options.homePath });
  const keyOf = (ref: TerminalRef) => `${ref.workspaceId}:${ref.tabId}`;
  async function readTab(ref: TerminalRef) {
    const workspaces = await boundedOperation(() => options.runtime.listWorkspaces(), 5000);
    return workspaces.find(workspace => workspace.id === ref.workspaceId)?.tabs.find(tab => tab.id === ref.tabId);
  }
  async function start(principal: RequestPrincipal, workspaceId: string, input: CanonicalTerminalLaunchInput, prepared?: PreparedWorkspaceTerminalLaunch): Promise<TerminalTab> {
    const ref = { workspaceId, tabId: input.tabId! };
    const existing = await readTab(ref);
    if (existing) return existing; // Repeated client tab identity never starts a second native root or restores proof.
    const hasNativeTabLifecycle = !!options.runtime.prepareNativeTab && !!options.runtime.completeNativeTab;
    if (!prepared && (!options.host || !options.routines || !options.computerId || !hasNativeTabLifecycle
      || !["jwt", "platform-verified"].includes(principal.source))) return options.runtime.createTab(workspaceId, {
      tabId: ref.tabId, name: input.name, cwd: input.cwd, accessScope: "owner", agent: { providerId: input.managedLaunch.harness },
      command: terminalNativeOrdinaryCommand(input.managedLaunch),
    });
    const { host, credentials } = options;
    const observed = !prepared && input.managedLaunch.harness === "claude" && !(credentials && host?.startWithEnvironment)
      ? await options.launcher.buildObservedClaude?.(input.cwd) : undefined;
    const launch = prepared ? TerminalHostLaunchSchema.parse(prepared.launch)
      : observed?.launch ?? await options.launcher.build(input.managedLaunch, input.cwd);
    if (!host) return options.runtime.createTab(workspaceId, { tabId: ref.tabId, name: input.name, cwd: input.cwd,
      accessScope: "owner", agent: { providerId: input.managedLaunch.harness }, command: agentLaunchTerminalCommand(launch) });
    if (!hasNativeTabLifecycle) throw new TerminalRuntimeError("unavailable");
    const startWithEnvironment = host.startWithEnvironment?.bind(host);
    if (credentials && startWithEnvironment) {
      return credentials.launch(({ env }) => startNative(principal, ref, input, launch, prepared, undefined, (hostInput) => startWithEnvironment(hostInput, env)));
    }
    return (await startNative(principal, ref, input, launch, prepared, observed?.claudeExecutable, host.start.bind(host))).tab;
  }

  async function startNative(
    principal: RequestPrincipal, ref: TerminalRef, input: CanonicalTerminalLaunchInput,
    launch: HostStartInput["launch"], prepared: PreparedWorkspaceTerminalLaunch | undefined, claudeExecutable: string | undefined,
    startHost: (input: HostStartInput) => Promise<HostStartResult & { lifetime?: TerminalCredentialLifetime }>,
  ): Promise<TerminalCredentialLaunchResult> {
    const { workspaceId } = ref, key = keyOf(ref);
    const controller = new AbortController(); let retained: RetainedTerminalStartup | undefined;
    let source: ReturnType<typeof createTerminalRoutineSource> | undefined, canonical: TerminalTab | undefined;
    let expiry: NodeJS.Timeout | undefined;
    let expectedHost: import("@matrix-os/contracts").TerminalNativeHostRef | undefined;
    let admittedIncarnation: string | undefined, settlementToken: string | undefined;
    let dispatchSettled = false;
    let launchRepoKey: string | undefined;
    let nativeSession: TerminalNativeSessionFacts | null = null;
    let nativeSessionObservation: "pending" | "observed" | "invalidated" = "pending";
    async function settle(outcome: "never-dispatched" | "settled" | "uncertain", attach: boolean) {
      if (!expectedHost || !admittedIncarnation || !settlementToken) throw new TerminalRuntimeError("unavailable");
      const token = settlementToken; settlementToken = undefined; // One attempt, including response loss.
      return options.runtime.completeNativeTab!(ref, { expectedIncarnation: admittedIncarnation, nativeHost: expectedHost,
        settlementToken: token, outcome, attach });
    }
    const end = () => { if (controller.signal.aborted) return; controller.abort(); clearTimeout(expiry); nativeSession = null; source?.end(); retained?.retire(); if (entries.get(key)?.end === end) entries.delete(key); };
    const close = async () => { end(); await source?.close(); };
    const privateCurrent = () => !closed && !controller.signal.aborted && !!retained && retained.current() && !retained.signal.aborted && retained.identity.generation === options.generation;
    async function verifyCurrentRecord(trx?: Parameters<RoutineSourceProducer["validateWithin"]>[1]) {
      const incarnation = admittedIncarnation, routines = options.routines;
      if (!privateCurrent() || !canonical?.incarnation || !expectedHost || !incarnation || !routines) return false;
      // Use the local atomic canonical record and exact collaboration binding, without UDS/manager RPC.
      try {
        const current = await boundedOperation(() => canonicalStore.getTab(ref), 1000, controller.signal);
        const valid = privateCurrent() && current?.incarnation === incarnation && current.createdAt === canonical.createdAt
          && current.accessScope === "owner" && ["running", "idle"].includes(current.status)
          && current.nativeHost?.path === expectedHost.path && current.nativeHost?.generation === expectedHost.generation
          && !current.nativeHost.stopRequested && !current.nativeHost.dispatchPending;
        if (valid) {
          const shared = await boundedOperation(() => routines.isShared(ref, incarnation, trx), 1000, controller.signal);
          if (shared === false && privateCurrent()) return true;
        }
      } catch (error) { console.warn("[terminal-launch] Current source unavailable", error instanceof Error ? error.name : "UnknownError"); }
      return false;
    }
    async function currentRecord(trx?: Parameters<RoutineSourceProducer["validateWithin"]>[1]) {
      const current = await verifyCurrentRecord(trx);
      if (!current) end();
      return current;
    }
    async function readNativeSession(query: Parameters<TerminalNativeSessionFactsReader>[0], verify: () => Promise<boolean>) {
      const fact = nativeSession;
      if (!fact || !source || query.workspaceId !== ref.workspaceId || query.tabId !== ref.tabId
        || query.incarnation !== admittedIncarnation || query.ownerId !== principal.userId
        || retained?.nativeSessionPending?.()) return null;
      return await verify() && fact === nativeSession && !retained?.nativeSessionPending?.() ? { ...fact } : null;
    }
    // This transitional port is authority-free until this reserved record is finalized.
    const port: TerminalSourcePort = {
      end, close,
      invoke: (operation, writer, signal) => {
        if (!privateCurrent()) { end(); return Promise.resolve(terminalUnavailable(operation)); }
        return source ? source.invoke(operation, writer, signal) : Promise.resolve(terminalUnavailable(operation));
      },
      ...(!prepared && input.managedLaunch.harness === "claude" ? {
        async nativeSessionStarted(observation: TerminalNativeSessionObservation | null, signal: AbortSignal) {
          if (!privateCurrent() || signal.aborted) return;
          if (!observation) {
            nativeSession = null;
            nativeSessionObservation = "invalidated";
            return;
          }
          if (nativeSessionObservation !== "pending") return;
          nativeSessionObservation = "observed";
          const fact = await boundedOperation(() => claudeNativeSessionFacts(observation, options.homePath), 1000, signal);
          if (privateCurrent() && !signal.aborted && nativeSessionObservation === "observed") nativeSession = fact;
        },
      } : {}),
    };
    try {
      const result = await startHost({ launch, cols: 120, rows: 36, claudeExecutable,
        async onPrepared(reference) {
          expectedHost = TerminalNativeHostRefSchema.parse({ path: reference.path, generation: options.generation });
          const reserved = await options.runtime.prepareNativeTab!(workspaceId, { tabId: ref.tabId, name: input.name, cwd: input.cwd,
            agent: { providerId: input.managedLaunch.harness }, nativeHost: expectedHost });
          settlementToken = reserved.settlementToken;
          canonical = TerminalTabSchema.parse(reserved.tab);
          if (canonical.id !== ref.tabId || canonical.workspaceId !== workspaceId || canonical.status !== "starting"
            || !canonical.incarnation || !canonical.nativeHost?.dispatchPending || canonical.nativeHost.path !== expectedHost.path
            || canonical.nativeHost.generation !== expectedHost.generation || canonical.nativeHost.stopRequested) throw new TerminalRuntimeError("conflict");
          admittedIncarnation = canonical.incarnation;
          if (options.ownerIds.includes(principal.userId)) {
            launchRepoKey = await options.launchRepo?.capture(launch.cwd, canonical.cwd);
          }
        },
        onDispatchSettled: () => { dispatchSettled = true; },
        async onBound(startup) {
        if (closed || entries.size >= 32 || !options.computerId || !options.routines || !["jwt", "platform-verified"].includes(principal.source)
          || !options.ownerIds.includes(principal.userId) || !admittedIncarnation || startup.identity.generation !== options.generation || !startup.current() || startup.signal.aborted) return undefined;
        retained = startup;
        startup.signal.addEventListener("abort", end, { once: true });
        controller.signal.addEventListener("abort", () => startup.signal.removeEventListener("abort", end), { once: true });
        entries.set(key, {
          ref, incarnation: admittedIncarnation, end, close, current: currentRecord,
          readNativeSession: query => readNativeSession(query, currentRecord),
          readNativeSessionForSidebar: query => readNativeSession(query, verifyCurrentRecord),
          canReadSidebarTopic: ownerId => ownerId === principal.userId && privateCurrent() && !!source
            && !!nativeSession && (nativeSession.harness === "codex" || !!nativeSession.transcriptPath)
            && !retained?.nativeSessionPending?.(),
        });
        expiry = setTimeout(end, 30 * 60000); expiry.unref();
        return port; // Never waits for createTab, never manufactures an interim source/Chat/run.
      } });
      if (!expectedHost || !admittedIncarnation || result.reference.path !== expectedHost.path) throw new TerminalRuntimeError("unavailable");
      canonical = TerminalTabSchema.parse(await settle(dispatchSettled ? "settled" : "uncertain", true));
      const exactTab = canonical.id === ref.tabId && canonical.workspaceId === workspaceId && canonical.incarnation === admittedIncarnation
        && canonical.nativeHost?.path === result.reference.path && canonical.nativeHost.generation === expectedHost.generation;
      if (exactTab && dispatchSettled && canonical.status === "running") {
        enqueueHostedLaunchRepo(options.launchRepo, canonical, launchRepoKey);
      }
      const { lifetime } = result;
      const incarnation = admittedIncarnation, nativeHost = expectedHost;
      const credentialResult = { tab: canonical, lifetime: exactTab && lifetime ? {
        signal: lifetime.signal,
        async isCurrent(signal: AbortSignal) {
          if (!await lifetime.isCurrent(signal)) return false;
          const current = await canonicalStore.getTab(ref);
          return current?.incarnation === incarnation && current.accessScope === "owner"
            && (current.status === "running" || current.status === "idle")
            && current.nativeHost?.path === nativeHost.path && current.nativeHost.generation === nativeHost.generation
            && !current.nativeHost.stopRequested && !current.nativeHost.dispatchPending;
        },
      } : undefined };
      if (!exactTab || !privateCurrent() || !await retained!.verifyCurrent() || !await currentRecord()) {
        await close();
        return credentialResult;
      }
      // Full Access is assigned only after the retained host and private owner record agree.
      const policy: RoutineSourcePolicy = prepared?.policy ?? { live: true, scope: "personal", interactionMode: "default",
        permissionMode: "full_access", originCeiling: "full", revision: "terminal-native-full-v1" };
      source = createTerminalRoutineSource({ ...options.routines!, computerId: options.computerId, homePath: options.homePath,
        admission: { principal, harness: input.managedLaunch.harness, sessionId: key, incarnationId: canonical.incarnation!, launchId: randomUUID(),
          generation: createHash("sha256").update(retained!.heldGeneration).digest("hex"), supervisor: retained!.identity.supervisor, host: retained!.identity.host, root: retained!.identity.root, policy },
        signal: AbortSignal.any([controller.signal, retained!.signal]), current: privateCurrent, validateCurrent: currentRecord, preflightCurrent: () => retained!.verifyCurrent(), readProcess: options.readProcess });
      return credentialResult;
    } catch (error) {
      await close();
      // Only the actual host lifecycle can prove no dispatch. Otherwise preserve
      // uncertainty; neither return/throw nor missing descriptor is absence proof.
      if (expectedHost && admittedIncarnation && settlementToken) {
        try {
          const current = await canonicalStore.getTab(ref);
          if (current?.nativeHost?.dispatchPending) await settle(error instanceof TerminalHostStartError && error.phase === "never-dispatched"
            ? "never-dispatched" : dispatchSettled ? "settled" : "uncertain", false);
        } catch (cleanupError) { console.warn("[terminal-launch] Pending recovery retained", cleanupError instanceof Error ? cleanupError.name : "UnknownError"); }
      }
      settlementToken = undefined;
      throw error; // No native stop, retry or fallback after possible dispatch.
    }
  }
  function admit(rawPrincipal: RequestPrincipal, workspaceInput: string, rawInput: CanonicalTerminalLaunchInput, prepared?: PreparedWorkspaceTerminalLaunch) {
      const principal = { ...rawPrincipal }, workspaceId = TerminalWorkspaceIdSchema.parse(workspaceInput);
      if (closed || !SAFE_PRINCIPAL_USER_ID.test(principal.userId) || !options.ownerIds.includes(principal.userId)) return Promise.reject(new TerminalRuntimeError("unavailable"));
      const input = { ...rawInput, managedLaunch: TerminalManagedLaunchSchema.parse(rawInput.managedLaunch), tabId: rawInput.tabId ? TerminalTabIdSchema.parse(rawInput.tabId) : `tt_${randomUUID().replaceAll("-", "")}` };
      const key = keyOf({ workspaceId, tabId: input.tabId }), digest = JSON.stringify([principal, input]), old = pending.get(key);
      if (old) return old.digest === digest ? old.work : Promise.reject(new TerminalRuntimeError("conflict"));
      if (pending.size >= 64) return Promise.reject(new TerminalRuntimeError("capacity"));
      const work = start(principal, workspaceId, input, prepared).finally(() => pending.delete(key)); pending.set(key, { digest, work }); return work;
  }
  return {
    launch: admit,
    launchPrepared(prepared) { return admit(prepared.principal, prepared.workspaceId, { name: prepared.name, cwd: prepared.cwd, managedLaunch: { harness: prepared.harness } }, structuredClone(prepared)); },
    fence(ref, expectedIncarnation) {
      const entry = entries.get(keyOf(ref));
      if (entry && (expectedIncarnation === undefined || entry.incarnation === expectedIncarnation)) entry.end();
    },
    fenceWorkspace(workspaceId) { for (const entry of entries.values()) if (entry.ref.workspaceId === workspaceId) entry.end(); },
    async available(ref) { const entry = entries.get(keyOf(ref)); return entry ? entry.current() : false; },
    async readNativeSession(query) {
      if (query.computerId !== options.computerId) return null;
      return await entries.get(keyOf(query))?.readNativeSession(query) ?? null;
    },
    async readNativeSessionForSidebar(query) {
      if (query.computerId !== options.computerId) return null;
      return await entries.get(keyOf(query))?.readNativeSessionForSidebar(query) ?? null;
    },
    nativeSidebarTopicCandidates(ownerId, computerId) {
      if (computerId !== options.computerId) return [];
      return Array.from(entries.values()).flatMap(entry => entry.canReadSidebarTopic(ownerId)
        ? [{ ...entry.ref, incarnation: entry.incarnation }] : []);
    },
    async close() { closed = true; const draining = [...entries.values()].map(entry => entry.close()); await Promise.allSettled(draining); },
  };
}
