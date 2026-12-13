import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { vi } from "vitest";
import { ProviderSettingsSnapshotSchema, type ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { createAgentLauncher } from "../../packages/gateway/src/agent-launcher";
import { createAgentSessionManager } from "../../packages/gateway/src/agent-session-manager";
import { createBackgroundAgentRuntime } from "../../packages/gateway/src/background-agent-runtime";
import { codexNativeEnvironment } from "../../packages/gateway/src/ai-providers/codex-native-environment";
import { createCodexNativeAccountMetadataReader } from "../../packages/gateway/src/ai-providers/codex-native-account-metadata";
import { nativeAccountPrincipalFingerprint } from "../../packages/gateway/src/ai-providers/native-account-metadata-binding";
import { createCanonicalCodingChatProviderAdapter } from "../../packages/gateway/src/chat/coding-provider-adapter";
import { createCodexControlClient } from "../../packages/gateway/src/coding-agents/codex-control-client";
import { createCodexEventBridge } from "../../packages/gateway/src/coding-agents/codex-event-bridge";
import { createCodingAgentThreadStore, type CodingAgentProviderAdapter } from "../../packages/gateway/src/coding-agents/thread-store";
import { createWorkspaceCodingAgentProvider } from "../../packages/gateway/src/coding-agents/workspace-provider";
import { createNativeCodexRuntime } from "../../packages/gateway/src/server/native-codex-runtime";
import { createWorkspaceSessionOrchestrator } from "../../packages/gateway/src/workspace-session-orchestrator";
import { createWorktreeManager } from "../../packages/gateway/src/worktree-manager";

/**
 * The production Codex Chat path as server.ts composes it, around the installed QA fake `codex`:
 * native account admission (createNativeCodexRuntime, its real app-server account reader and the
 * saved consent in settings.json), the agent launcher's verified app-server runner, the agent session
 * manager, the workspace session orchestrator, the background agent runtime, the Codex control
 * client, the event bridge, the workspace provider and the thread store.
 * Named fixtures, as in tests/gateway/bots/routine-cli-codex-support.ts: the Linux systemd transport
 * (the background runner is spawned directly instead of as a `matrix-chat-job-*.service`) and the
 * bubblewrap sandbox preflight. Everything inside the runner and the fake is the real process.
 */
export async function createCodexProductionPath(options: {
  home: string; prefix: string; codexExecutable: string; ownerId: string;
  /** The Provider Settings snapshot Chat reads; its revision must equal the saved settings revision. */
  snapshot: () => ProviderSettingsSnapshot;
  extraProviders?: CodingAgentProviderAdapter[];
}) {
  const { home, codexExecutable } = options;
  const environment = () => codexNativeEnvironment(home, { PATH: process.env.PATH ?? "", MATRIX_NODE_PREFIX: options.prefix });

  // Consent, saved the way Settings saves it after a verified Codex login: the generation of the
  // account the native reader observes through the fake app-server.
  const reader = createCodexNativeAccountMetadataReader({ executable: codexExecutable, cwd: home, environment: environment() });
  const metadata = await reader({ includeUsage: false });
  const generation = metadata ? nativeAccountPrincipalFingerprint(metadata) : null;
  if (!metadata || !generation) throw new Error("The fake Codex account was not observed");
  await mkdir(join(home, "system", "ai-providers"), { recursive: true });
  await writeFile(join(home, "system", "ai-providers", "settings.json"), JSON.stringify({ schemaVersion: 1, revision: options.snapshot().revision,
    harnesses: [{ id: "codex", driverId: "codex", harness: "codex", displayName: "Codex", accentColor: null, enabled: true,
      selectedAccountId: "owner_codex", accessSourceId: "owner_openai_profile", nativeAccountGeneration: generation, nativeAccountConsentRevision: 1,
      route: { kind: "fixed", providerId: "openai", modelId: "openai/gpt-5.6" } }],
    accountProfiles: [], gatewayPolicy: null, receipts: [] }));

  // Named Linux systemd transport fixture (copied from routine-cli-codex-support.ts).
  const services = new Map<string, { child: ChildProcess; closed: Promise<unknown> }>();
  const background = createBackgroundAgentRuntime({ homePath: home, withLock: async (_path, work) => work(),
    spawnPrivate(_command, args, spawnOptions) {
      const unit = args.find(arg => arg.startsWith("--unit="))!.slice(7), commandAt = args.indexOf("--") + 1;
      const child = spawn(args[commandAt]!, args.slice(commandAt + 1), { stdio: spawnOptions.stdio,
        env: { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR, MATRIX_NO_TELEMETRY: "1" } });
      services.set(unit, { child, closed: new Promise(done => child.once("close", done)) });
      return child as never;
    },
    runCommand: async (_command, args) => {
      // `systemd-run --user --unit=matrix-chat-job-… -- node background-agent-runner.mjs <launch.json>`
      const unitArg = args.find(arg => arg.startsWith("--unit="));
      if (unitArg && args.includes("--")) {
        const commandAt = args.indexOf("--") + 1;
        const child = spawn(args[commandAt]!, args.slice(commandAt + 1), { stdio: "ignore",
          env: { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR, MATRIX_NO_TELEMETRY: "1" } });
        services.set(unitArg.slice(7), { child, closed: new Promise(done => child.once("close", done)) });
        return { stdout: "", stderr: "" };
      }
      if (args.includes("show")) return { stdout: args.filter(arg => arg.endsWith(".service")).map(unit => {
        const child = services.get(unit)?.child, active = !!child && child.exitCode === null && child.signalCode === null;
        return `Id=${unit}\nLoadState=loaded\nActiveState=${active ? "active" : "inactive"}\nSubState=${active ? "running" : "dead"}\n`;
      }).join("\n"), stderr: "" };
      if (args.includes("stop")) { const service = services.get(args.at(-1)!); service?.child.kill("SIGTERM"); await service?.closed; return { stdout: "", stderr: "" }; }
      throw new Error("Unimplemented named systemd fixture operation");
    },
  });
  let workspace: ReturnType<typeof createWorkspaceSessionOrchestrator> | undefined;
  const native = createNativeCodexRuntime({ homePath: home, executable: codexExecutable, ownerIds: [options.ownerId], environment,
    profileGuard: { assertReadable: async () => undefined },
    getSettings: () => ({ getSnapshot: async () => options.snapshot() }), getRuntime: () => workspace });
  const worktreeManager = createWorktreeManager({ homePath: home, runCommand: vi.fn(async () => ({ stdout: "", stderr: "" })) });
  const manager = createAgentSessionManager({ homePath: home, worktreeManager,
    agentLauncher: createAgentLauncher({ runtimeHome: home, codexExecutable }), terminalRuntime: {} as never,
    backgroundRuntime: background, startupRetryDelaysMs: [], resolveNativeCodexSubscription: native.resolveSubscription,
    beforeProjectSessionRemove: native.beforeProjectSessionRemove });
  workspace = createWorkspaceSessionOrchestrator({ homePath: home, projectManager: {} as never, worktreeManager, agentSessionManager: manager,
    agentSandbox: { preflight: async (input: { worktreePath: string }) => ({ ok: true, sandbox: { enabled: true, writableRoots: [input.worktreePath] } }),
      cleanup: async () => {} } as never, sessionRuntimeBridge: {} as never });
  const control = createCodexControlClient({ homePath: home });
  const events = createCodexEventBridge({ homePath: home, codexExecutable, pollIntervalMs: 50,
    isRuntimeAlive: async sessionId => { const result = await manager.getSession(sessionId); return result.ok && result.session.runtime.status === "running"; } });
  const provider = createWorkspaceCodingAgentProvider({ providerId: "codex", agent: "codex", runtime: workspace, codexControl: control,
    codexEvents: events, backgroundRuntime: background, codexAdmission: native.admission });
  const threads = createCodingAgentThreadStore({ homePath: home, providers: [provider, ...options.extraProviders ?? []] });
  events.attachThreadStore(threads);
  const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads, homePath: home });
  return {
    adapter, threads, metadata, generation, services,
    async close() {
      await background.close();
      for (const service of services.values()) {
        if (service.child.exitCode === null && service.child.signalCode === null) service.child.kill("SIGTERM");
        const timer = setTimeout(() => service.child.kill("SIGKILL"), 1500); await service.closed; clearTimeout(timer);
      }
      await events.shutdown(); await threads.shutdownTurns(); manager.shutdown(); await workspace!.close();
    },
  };
}

/** The switch fixture's Settings snapshot with Codex on the production native account id (`owner_codex`). */
export function withCodexNativeAccount(snapshot: ProviderSettingsSnapshot): ProviderSettingsSnapshot {
  return ProviderSettingsSnapshotSchema.parse({
    ...snapshot,
    accessSources: snapshot.accessSources.map(source => source.id === "owner_openai_profile"
      ? { ...source, accountId: "owner_codex", fundingKind: "owner_account" } : source),
    accounts: snapshot.accounts.map(account => account.id === "owner_openai_profile"
      ? { ...account, id: "owner_codex", displayName: "Codex", authMethod: "terminal" } : account),
    harnesses: snapshot.harnesses.map(harness => harness.harness === "codex" ? { ...harness, selectedAccountId: "owner_codex",
      accountIds: harness.accountIds.map(id => id === "owner_openai_profile" ? "owner_codex" : id) } : harness),
  });
}
