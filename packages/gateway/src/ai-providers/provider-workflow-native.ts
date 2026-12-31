import { PI_VERIFIED_VERSION } from "./pi-settings-auth.js";
import { createHermesTerminalWorkflow } from "./hermes-terminal-workflow.js";
import { antigravityInstallCommand, createAntigravityTerminalWorkflow } from "./antigravity-terminal-workflow.js";
import type { AntigravityCliProbe } from "../coding-agents/antigravity-cli.js";
import type { createHermesTerminalLoginRuntime } from "./hermes-terminal-login.js";
import type { createGenericNativeWriter, GenericNativeWriterProfile } from "./generic-native-writer.js";
import type { createHermesSettingsConnection } from "./hermes-settings-auth.js";
import type { NativeAccountCompletionProof } from "./native-account-metadata-binding.js";
import { nativeWorkflowConnectionOptions } from "./native-workflow-options.js";
import { createClaudeNativeConnectCompletion } from "./claude-native-connect-completion.js";
import { discoverExistingCodexLogin } from "./existing-codex-login.js";
import { observeNativeCommandCompletion } from './native-command-completion.js';
import { authenticatedNativeHarness } from "./native-workflow-account.js";
import type { createPiSettingsConnection } from "./pi-settings-auth.js";
import type { createOpenClawSettingsConnection } from "./openclaw-settings-auth.js";
import type { createOpenCodeSettingsConnection } from "./opencode-settings-auth.js";
import type { createCodexSettingsConnection } from "./codex-settings-connection.js";
import type { createClaudeSettingsLogin } from "./provider-workflow-browser.js";
import type { NativeProviderProfileGuard } from "./native-provider-profile-guard.js";
import type { ProviderKeyVerifier } from "./provider-workflow-key.js";
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CODEX_VERIFIED_NPM_PACKAGE, type TerminalRef, type AiProviderSnapshotV3, type ProviderWorkflowStart } from '@matrix-os/contracts';
import type { TerminalRuntimeSocketClient } from '@matrix-os/terminal-runtime';
import type { ProviderSettingsStoreWriter } from './provider-settings-store.js';
import { ProviderSettingsStoreError } from './provider-settings-errors.js';
import { ProviderWorkflowError, ProviderWorkflowNotStartedError, type ProviderWorkflowAdapter } from './provider-workflows.js';
/** Extract only the known device flow. Raw terminal output never leaves this adapter. */
export function extractProviderDeviceCode(raw: string): {
  authorizationUrl: string;
  deviceCode: string;
} | null {
  const text = raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').slice(-16384);
  const url = text.match(/https:\/\/auth\.openai\.com\/codex\/device(?=\s|$)/)?.[0];
  const code = text.match(/\b([A-Z0-9]{4,8}-[A-Z0-9]{4,8})\b/)?.[1];
  return url && code ? { authorizationUrl: url, deviceCode: code } : null;
}
const packages = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex', opencode: 'opencode-ai', pi: '@earendil-works/pi-coding-agent' } as const;
function quote(value: string) { return `'${value.replaceAll("'", "'\\''")}'`; }
export async function createNativeProviderWorkflowAdapters(options: {
  store: ProviderSettingsStoreWriter;
  terminal: Pick<TerminalRuntimeSocketClient, 'ensureWorkspace' | 'createTab' | 'terminateTab' | 'attach' | 'listWorkspaces'>
    & Partial<Pick<TerminalRuntimeSocketClient, 'getCommandResult'>>;
  runtimePrefix?: string;
  hermesCodexReuse?: () => Promise<void>;
  hermesTerminalLogin?: ReturnType<typeof createHermesTerminalLoginRuntime>;
  hermesConnection?: ReturnType<typeof createHermesSettingsConnection>;
  claudeBrowserLogin?: ReturnType<typeof createClaudeSettingsLogin>;
  codexSettingsConnection?: ReturnType<typeof createCodexSettingsConnection>;
  /** Evict the native source after canonical consent, before success publication. */
  onLoginSucceeded?: (harness: "claude" | "codex") => void;
  piConnection?: ReturnType<typeof createPiSettingsConnection>;
  openclawConnection?: ReturnType<typeof createOpenClawSettingsConnection>;
  opencodeConnection?: ReturnType<typeof createOpenCodeSettingsConnection>;
  profileGuard?: NativeProviderProfileGuard;
  genericWriter?: ReturnType<typeof createGenericNativeWriter>;
  inventory?: () => Promise<AiProviderSnapshotV3['drivers']>;
  /** Shared bounded `agy models` probe: Antigravity sign-in completion and install confirmation. */
  antigravityProbe?: AntigravityCliProbe;
  hostControl?: {
    available: boolean;
    run(action: 'cancel-install', harness: 'hermes' | 'openclaw'): Promise<void>;
  };
  verifyKeys?: Partial<Record<'codex' | 'claude' | 'opencode' | 'pi' | 'hermes' | 'openclaw', ProviderKeyVerifier>>;
}): Promise<ProviderWorkflowAdapter[]> {
  if (!options.store || !options.terminal)
    throw new Error('Native workflow dependencies required');
  const prefix = resolve(options.runtimePrefix ?? '/opt/matrix/runtime/node');
  // Never uninstall arbitrary owner/local executables. Only a real, fixed managed runtime tree.
  let managed = false;
  if (prefix === '/opt/matrix/runtime/node') {
    try {
      const metadata = await lstat(prefix);
      managed = metadata.isDirectory() && !metadata.isSymbolicLink() && await realpath(prefix) === prefix;
    }
    catch (error) {
      if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.warn('[provider-workflow] Managed prefix unavailable:', error instanceof Error ? error.name : 'UnknownError');
    }
  }
  // Only a foreground Connect completion records new enablement intent. Catalog
  // reads and native credential observation never restore an owner's old Off.
  const enableConnectedHarness = async (id: string, key: string) => {
    const current = await options.store.getSnapshot({ refresh: true });
    const exact = current.harnesses.find(row => row.id === id);
    if (!exact || current.access.mode !== 'writable') throw new ProviderWorkflowError('unavailable');
    if (exact.enabled) return;
    await options.store.mutate({ type: 'set_harness_enabled', harnessInstanceId: id,
      enabled: true, expectedRevision: current.revision, idempotencyKey: key });
  };
  const enableConnectedKey = async (id: string, key: string, provider: "openai" | "anthropic" | "openrouter") => {
    const current = await options.store.getSnapshot({ refresh: true });
    const exact = current.harnesses.find(row => row.id === id);
    if (exact?.harness !== "claude" || provider !== "anthropic") return enableConnectedHarness(id, key);
    const source = current.accessSources.find(row => row.id === "owner_anthropic_key" && row.providerId === provider);
    if (!source || current.access.mode !== "writable" || !source.eligibleModelIds.includes(exact.route.modelId)) throw new ProviderWorkflowError("unavailable");
    // Fixed Claude refuses public access-source writes; only this verified key path may select the key.
    if (!options.store.completeClaudeKeyConnection) throw new ProviderWorkflowError("unavailable");
    await options.store.completeClaudeKeyConnection({ harnessInstanceId: id, expectedRevision: current.revision, idempotencyKey: key });
  };
  const snapshot = await options.store.getSnapshot();
  const hostControl = options.hostControl ?? await nativeHostControl();
  if (snapshot.access.mode !== 'writable')
    return [];
  const inventory = options.inventory ? await options.inventory() : [];
  const rows: Array<Pick<typeof snapshot.harnesses[number], 'id' | 'harness' | 'displayName' | 'installState' | 'loginMethods' | 'selectedAccountId'>> = snapshot.harnesses.map(row => ({ ...row, loginMethods: [...row.loginMethods] }));
  // A signed-out agy has no Settings row until its first sign-in; its driver row makes Sign in with Google reachable.
  for (const driver of inventory) {
    const kind = driver.id === 'claude_code' ? 'claude' : driver.id;
    if (!['claude', 'codex', 'pi', 'opencode', 'hermes', 'openclaw', 'antigravity'].includes(kind) || rows.some(row => row.harness === kind))
      continue;
    rows.push({ id: `harness_${driver.id}`, harness: kind as typeof rows[number]['harness'], displayName: driver.displayName, installState: driver.installState, loginMethods: [], selectedAccountId: null });
  }
  return Promise.all(rows.map(async harness => {
    let opencodeCapability = { login: false, apiKey: false };
    if (harness.harness === "opencode" && harness.installState === "installed" && options.opencodeConnection) {
      try { opencodeCapability = await options.opencodeConnection.capabilities(); }
      catch (error) { console.warn("[provider-workflow] OpenCode auth capabilities unavailable:", error instanceof Error ? error.name : "UnknownError"); }
    }
    if (harness.harness === "pi" && harness.installState === "installed" && options.piConnection) {
      try { opencodeCapability = await options.piConnection.capabilities(); }
      catch (error) { console.warn("[provider-workflow] Pi auth capabilities unavailable:", error instanceof Error ? error.name : "UnknownError"); }
    }
    if (harness.harness === "openclaw" && harness.installState === "installed" && options.openclawConnection) {
      opencodeCapability = await options.openclawConnection.capabilities();
    }
    if (harness.harness === "hermes" && harness.installState === "installed" && options.hermesConnection) opencodeCapability = await options.hermesConnection.capabilities();
    const settingsConnection = harness.harness === "hermes" ? options.hermesConnection : harness.harness === "openclaw" ? options.openclawConnection : harness.harness === "pi" ? options.piConnection : harness.harness === "opencode" ? options.opencodeConnection : undefined;
    const packageName = harness.harness in packages ? packages[harness.harness as keyof typeof packages] : null;
    const antigravity = harness.harness === 'antigravity';
    // Antigravity owns its Google sign-in; the Settings login coordinator has no Antigravity path.
    const canAntigravityLogin = antigravity && harness.installState === 'installed' && !!options.antigravityProbe;
    const antigravityInstall = antigravity && !!options.antigravityProbe;
    const canHermesLogin = harness.harness === 'hermes' && harness.installState === 'installed' && !!options.genericWriter && typeof options.terminal.getCommandResult === 'function' && await options.hermesTerminalLogin?.available() === true;
    const canLogin = harness.installState === 'installed' && harness.loginMethods.includes('terminal') && (harness.harness === 'claude' || harness.harness === 'codex' && snapshot.access.mode === 'writable');
    const canBrowserLogin = canLogin && harness.harness === 'claude' && !!options.claudeBrowserLogin;
    const [canDeviceLogin, captureExistingCodexLogin] = harness.harness === 'codex' ? await Promise.all([
      canLogin && !!options.store.completeCodexNativeLogin && options.codexSettingsConnection?.available(),
      discoverExistingCodexLogin(options.store, snapshot, harness.id),
    ]) : [];
    const system = harness.harness === 'hermes' || harness.harness === 'openclaw';
    const keyAdapter = harness.installState === 'installed' && !antigravity ? options.verifyKeys?.[harness.harness as keyof NonNullable<typeof options.verifyKeys>] : undefined;
    const loginMethods: NonNullable<ProviderWorkflowStart['method']>[] = [
      ...(canBrowserLogin ? ['browser' as const] : []),
      ...(captureExistingCodexLogin ? ['existing_codex' as const] : []),
      ...(canDeviceLogin ? ['device_code' as const] : []),
      ...(canLogin || canHermesLogin || canAntigravityLogin ? ['terminal' as const] : []),
    ];
    const apiKeyProviders = opencodeCapability.apiKey && settingsConnection && "apiKeyProviders" in settingsConnection
      ? [...await settingsConnection.apiKeyProviders()] : opencodeCapability.apiKey ? ['openai' as const] : keyAdapter && ['claude', 'codex'].includes(harness.harness) ? [harness.harness === 'claude' ? 'anthropic' as const : 'openai' as const] : [];
    const nativeClaudeCompletion = createClaudeNativeConnectCompletion(options.store, harness.id);
    const confirmNativeLogin = async (idempotencyKey: string, startRevision?: number, current = () => true, verifyNativeAccount?: NativeAccountCompletionProof) => {
      const fresh = await options.store.getSnapshot({ refresh: true, includeNativeAccountMetadata: true, includeNativeAccountUsage: false });
      if (!current()) throw new ProviderWorkflowError('unavailable');
      if (harness.harness === 'codex') {
        if (startRevision === undefined || fresh.revision !== startRevision || fresh.access.mode !== 'writable' || !options.store.completeCodexNativeLogin) throw new ProviderWorkflowError('unavailable');
        await options.store.completeCodexNativeLogin({ harnessInstanceId: harness.id, expectedRevision: startRevision,
          idempotencyKey: `connect-${createHash('sha256').update(idempotencyKey).digest('hex')}`, ...(verifyNativeAccount ? { verifyNativeAccount } : {}) });
        options.onLoginSucceeded?.("codex");
        return;
      }
      const exact = authenticatedNativeHarness(fresh, harness.id, harness.harness);
      if (!exact) throw new ProviderWorkflowError('unavailable');
      if (!exact.enabled) await options.store.mutate({ type: 'set_harness_enabled', harnessInstanceId: exact.id,
        enabled: true, expectedRevision: fresh.revision,
        idempotencyKey: `connect-${createHash('sha256').update(idempotencyKey).digest('hex')}` });
      options.onLoginSucceeded?.("claude");
    };
    return {
      harnessInstanceId: harness.id, harness: harness.harness, displayName: harness.displayName, installState: harness.installState,
      loginMethods, apiKeyProviders,
      connectionOptions: nativeWorkflowConnectionOptions({ harness: harness.harness, methods: loginMethods, keyProviders: apiKeyProviders }),
      install: (!!packageName || system && hostControl.available || antigravityInstall) && harness.installState !== 'installed', uninstall: !!packageName && managed || system && hostControl.available,
      ...(opencodeCapability.apiKey && settingsConnection ? { verifyKey: settingsConnection.verifyKey } : keyAdapter ? { async verifyKey(key) {
        if (keyAdapter.connect) return keyAdapter.connect(key, () => enableConnectedKey(harness.id, `key-connect-${randomUUID()}`, key.providerId));
        await keyAdapter(key);
        await enableConnectedKey(harness.id, `key-connect-${randomUUID()}`, key.providerId);
      } } : {}),
      async start({ request, connectionOption, publish, registerCleanup }) {
        if (harness.harness === 'hermes' && request.kind === 'login') {
          if (!canHermesLogin || !options.hermesTerminalLogin || !options.genericWriter) throw new ProviderWorkflowNotStartedError();
          return createHermesTerminalWorkflow({ harnessInstanceId: harness.id, runtime: options.hermesTerminalLogin, terminal: options.terminal, store: options.store, writer: options.genericWriter })({request,connectionOption,publish,registerCleanup});
        }
        if (antigravity && request.kind === 'login') {
          if (!canAntigravityLogin || !options.antigravityProbe) throw new ProviderWorkflowNotStartedError();
          return createAntigravityTerminalWorkflow({ harnessInstanceId: harness.id, probe: options.antigravityProbe, terminal: options.terminal, store: options.store })({ request, connectionOption, publish, registerCleanup });
        }
        // Antigravity is never uninstalled from Settings and installs only through Google's installer.
        if (antigravity && (request.kind !== 'install' || !antigravityInstall)) throw new ProviderWorkflowNotStartedError();
        const codexTerminalLogin = harness.harness === 'codex' && request.kind === 'login' && request.method === 'terminal';
        const codexExistingLogin = harness.harness === 'codex' && request.kind === 'login' && request.method === 'existing_codex';
        if (request.kind === 'login' && harness.harness !== 'claude' && !(harness.harness === 'codex'
          && (request.method === 'terminal' || request.method === 'device_code' && canDeviceLogin || codexExistingLogin))) throw new ProviderWorkflowNotStartedError();
        if (request.kind === 'login' && request.harnessInstanceId !== harness.id) throw new ProviderWorkflowNotStartedError();
        if (request.kind === 'login' && (!request.method || !loginMethods.includes(request.method))) throw new ProviderWorkflowNotStartedError();
        if (connectionOption && (connectionOption.availability !== "available" || connectionOption.providerId !== (harness.harness === "claude" ? "anthropic" : "openai"))) throw new ProviderWorkflowNotStartedError();
        if (request.kind === 'login' && connectionOption && (connectionOption.authKind !== 'subscription'
          || connectionOption.billingKind !== 'subscription' || connectionOption.executionKind !== 'native'
          || connectionOption.method !== request.method)) throw new ProviderWorkflowNotStartedError();
        if (codexExistingLogin) {
          if (connectionOption?.id !== 'openai_existing_codex') throw new ProviderWorkflowNotStartedError();
          const proof = await captureExistingCodexLogin?.();
          if (!proof) throw new ProviderWorkflowNotStartedError();
          // No child or lease can survive a failed commit. Report its receipt
          // without handing off to a different authentication method.
          const cancel = async () => {};
          registerCleanup(cancel);
          try {
            await confirmNativeLogin(request.idempotencyKey, snapshot.revision, undefined, proof);
          } catch (error) {
            if (error instanceof ProviderSettingsStoreError) console.warn('[provider-workflow] Existing Codex completion failed:', error.code);
            throw error;
          }
          publish({ state: 'succeeded', safeFailure: null });
          return { cancel };
        }
        if (request.kind === 'login' && harness.harness === 'claude') {
          // No native resource exists during adoption. Register that fact before
          // a completion can fail after committing; failure must not strand the
          // workflow admission or fall back to another authentication process.
          if (await nativeClaudeCompletion.tryAdopt(request.idempotencyKey,
            () => registerCleanup(async () => {}))) {
            options.onLoginSucceeded?.("claude");
            publish({ state: 'succeeded', safeFailure: null });
            return { async cancel() {} };
          }
        }
        if (codexTerminalLogin && typeof options.terminal.getCommandResult !== 'function') throw new ProviderWorkflowNotStartedError();
        if (request.kind === 'login' && request.method === 'device_code') {
          if (harness.harness !== 'codex' || !canDeviceLogin || !options.codexSettingsConnection) throw new ProviderWorkflowNotStartedError();
          const fresh = await options.store.getSnapshot();
          const exact = fresh.harnesses.find(row => row.id === harness.id && row.harness === 'codex');
          if (!exact || exact.installState !== 'installed' || fresh.access.mode !== 'writable') throw new ProviderWorkflowNotStartedError();
          return options.codexSettingsConnection.start({ publish, registerCleanup,
            deferRecovery: options.store.deferCodexNativeRecovery?.bind(options.store),
            onSuccess: (proof, current) => {
              if (!proof) throw new ProviderWorkflowError("unavailable");
              return confirmNativeLogin(request.idempotencyKey, fresh.revision, current, proof);
            } });
        }
        if (request.kind === 'login' && request.method === 'browser') {
          if (harness.harness !== 'claude' || !options.claudeBrowserLogin) throw new ProviderWorkflowNotStartedError();
          return options.claudeBrowserLogin({ publish, registerCleanup,
            onSuccess: async () => {
              await nativeClaudeCompletion.complete(request.idempotencyKey);
              options.onLoginSucceeded?.("claude");
            } });
        }
        let releaseProfile: (() => void | Promise<void>) | undefined;
        if (request.kind !== "login" && options.profileGuard && (harness.harness === "codex" || harness.harness === "claude")) releaseProfile = await options.profileGuard.acquire(harness.harness, { kind: "write", durable: true });
        if (request.kind !== 'login' && ['pi', 'opencode', 'hermes', 'openclaw'].includes(harness.harness)) {
          if (!options.genericWriter) throw new ProviderWorkflowNotStartedError();
          releaseProfile = await options.genericWriter.acquire(harness.harness as GenericNativeWriterProfile);
        }
        let ref: TerminalRef | undefined;
        let uncertainName: string | undefined;
        let launchMayExist = false;
        const terminate = async () => {
          // Stop the privileged cgroup on both sides of Terminal reaping. The
          // second stop closes the pre-unit-launch race in the host installer.
          const failures: unknown[] = [];
          const host = system && request.kind === 'install';
          if (host)
            try {
              await hostControl.run('cancel-install', harness.harness as 'hermes' | 'openclaw');
            }
            catch (error) {
              failures.push(error);
            }
          try {
            await options.terminal.terminateTab(ref!, incarnation);
          }
          catch (error) {
            failures.push(error);
          }
          if (host)
            try {
              await hostControl.run('cancel-install', harness.harness as 'hermes' | 'openclaw');
            }
            catch (error) {
              failures.push(error);
            }
          if (!failures.length) await releaseProfile?.();
          if (failures.length)
            throw new ProviderWorkflowError('unavailable');
        };
        registerCleanup(async () => {
          if (!launchMayExist) { await releaseProfile?.(); return; }
          if (!ref && uncertainName) {
            const tab = (await options.terminal.listWorkspaces()).flatMap(w => w.tabs).find(t => t.name === uncertainName);
            if (tab) { ref = { workspaceId: tab.workspaceId, tabId: tab.id }; incarnation = tab.incarnation; }
          }
          if (!ref) throw new ProviderWorkflowError("unavailable");
          await terminate();
        });
        let incarnation: string | undefined;
        let nativeLoginStartRevision: number | undefined;
        if (request.kind === 'login') {
          const fresh = await options.store.getSnapshot();
          const current = fresh.harnesses.find(row => row.id === harness.id);
          if (!current || current.harness !== harness.harness)
            throw new ProviderWorkflowError('unavailable');
          launchMayExist = true;
          const result = await options.store.mutate({ type: 'start_login', harnessInstanceId: harness.id, accountId: current.selectedAccountId, method: 'terminal', expectedRevision: fresh.revision, idempotencyKey: request.idempotencyKey });
          if (result.kind !== 'login_attempt' || result.attempt.action.kind !== 'open_terminal')
            throw new ProviderWorkflowError('unavailable');
          // start_login persists its own revision. Bind to that returned receipt,
          // never a later refresh which could include an intervening Off.
          nativeLoginStartRevision = result.snapshot.revision;
          const [workspaceId, tabId] = result.attempt.action.terminalSessionId.split(':');
          ref = { workspaceId: workspaceId!, tabId: tabId! };
          try {
            const matching = (await options.terminal.listWorkspaces()).flatMap(w => w.tabs).find(t => t.workspaceId === workspaceId && t.id === tabId);
            if (!matching)
              throw new ProviderWorkflowError('unavailable');
            incarnation = matching.incarnation;
          }
          catch (error) {
            await options.terminal.terminateTab(ref!, incarnation);
            throw error;
          }
        }
        else {
          let launchRequested = false;
          const tabName = `provider-workflow-native-${harness.harness}-${request.kind}-${randomUUID().slice(0, 8)}`;
          uncertainName = tabName;
          try {
            if (!(packageName || system && hostControl.available || antigravityInstall) || request.kind === 'uninstall' && !(managed || system && hostControl.available))
              throw new ProviderWorkflowError('unavailable');
            const workspace = await options.terminal.ensureWorkspace();
            const versioned = harness.harness === 'codex' ? CODEX_VERIFIED_NPM_PACKAGE : harness.harness === 'pi' ? `${packageName}@${PI_VERIFIED_VERSION}` : `${packageName}@latest`;
            const command = antigravity ? antigravityInstallCommand(prefix) : system ? `sudo -n /opt/matrix/bin/matrix-agent-runtime-control ${request.kind} ${harness.harness}` : `${quote(`${prefix}/bin/npm`)} ${request.kind === 'install' ? 'install' : 'uninstall'} -g --prefix ${quote(prefix)} ${request.kind === 'uninstall' || harness.harness === 'pi' ? '--ignore-scripts ' : ''}${quote(request.kind === 'install' ? versioned : packageName!)}`;
            launchRequested = true; launchMayExist = true;
            const tab = await options.terminal.createTab(workspace.id, { name: tabName, cwd: '', ...(harness.harness === 'codex' || harness.harness === 'claude' ? { agent: { providerId: harness.harness } } : {}), command: ['sh', '-lc', command] });
            ref = { workspaceId: tab.workspaceId, tabId: tab.id };
            incarnation = tab.incarnation;
          } catch (error) {
            // A launch RPC failure may follow a successful native launch. Keep
            // its lease until restart rechecks durable runtime session liveness.
            if (!launchRequested) await releaseProfile?.();
            else {
              try {
                const launched = (await options.terminal.listWorkspaces()).flatMap(workspace => workspace.tabs).find(tab => tab.name === tabName);
                if (launched) {
                  ref = { workspaceId: launched.workspaceId, tabId: launched.id };
                  incarnation = launched.incarnation;
                  await terminate();
                }
              } catch (cleanupError) {
                console.warn('[provider-workflow] Ambiguous launch cleanup unavailable:', cleanupError instanceof Error ? cleanupError.name : 'UnknownError');
              }
            }
            throw error;
          }
        }
        let buffer = '';
        let stopped = false;
        let finishTask: Promise<void> | undefined;
        let cancelling = false;
        let timer: NodeJS.Timeout | undefined;
        let stream: ReturnType<TerminalRuntimeSocketClient['attach']> | undefined;
        let commandCompletion: ReturnType<typeof observeNativeCommandCompletion> | undefined;
        const completionAbort = new AbortController();
        const cancelCommand = async () => {
          // Keep Main's non-Codex login/install cancellation semantics intact.
          if (!codexTerminalLogin) {
            if (finishTask) { await finishTask; return; }
            cancelling = true;
            try {
              await terminate();
              stopped = true;
              if (timer) clearTimeout(timer);
              stream?.close();
              buffer = '';
            } finally { cancelling = false; }
            return;
          }
          cancelling = true;
          completionAbort.abort();
          commandCompletion?.stop();
          try {
            if (finishTask) { await finishTask; return; }
            await terminate();
            stopped = true;
            if (timer) clearTimeout(timer);
            stream?.close();
            buffer = '';
          } finally { cancelling = false; }
        };
        registerCleanup(codexTerminalLogin ? cancelCommand : async () => { await terminate(); if (finishTask) await finishTask; });
        const failStream = async () => {
          if (stopped || cancelling)
            return;
          cancelling = true;
          completionAbort.abort();
          commandCompletion?.stop();
          try {
            await terminate();
            if (timer)
              clearTimeout(timer);
            stopped = true;
            buffer = '';
            stream?.close();
            publish({ state: 'failed', safeFailure: 'unavailable' });
          }
          catch (error) {
            console.warn('[provider-workflow] Stream cleanup unavailable:', error instanceof Error ? error.name : 'UnknownError');
            publish({ safeFailure: 'unavailable' });
          }
          finally {
            cancelling = false;
          }
        };
        const finish = async (exitCode: number | null) => {
          if (stopped || cancelling)
            return;
          await releaseProfile?.();
          if (codexTerminalLogin && (stopped || cancelling || completionAbort.signal.aborted)) return;
          stopped = true;
          commandCompletion?.stop();
          if (timer)
            clearTimeout(timer);
          stream?.close();
          buffer = '';
          if (exitCode !== 0) {
            publish({ state: 'failed', safeFailure: 'rejected' });
            return;
          }
          try {
            if (request.kind === 'login') {
              if (harness.harness === 'claude') {
                await nativeClaudeCompletion.complete(request.idempotencyKey);
                options.onLoginSucceeded?.("claude");
              }
              else await confirmNativeLogin(request.idempotencyKey, nativeLoginStartRevision, () => !codexTerminalLogin || !completionAbort.signal.aborted);
              publish({ state: 'succeeded', safeFailure: null });
              return;
            }
            if (antigravity) {
              // No Settings row or catalog entry exists before sign-in; the binary probe is the install truth.
              const installed = (await options.antigravityProbe!({ refresh: true })).state !== 'missing';
              publish({ state: installed ? 'succeeded' : 'failed', safeFailure: installed ? null : 'unavailable' });
              return;
            }
            const confirmed = await options.store.getSnapshot({ refresh: true });
            const exact = confirmed.harnesses.find(row => row.id === harness.id) ?? confirmed.harnesses.find(row => row.harness === harness.harness);
            const installed = exact?.installState ?? confirmed.harnessCatalog.find(row => row.harness === harness.harness)?.installState;
            const success = request.kind === 'install' ? installed === 'installed' : installed === 'missing';
            publish({ state: success ? 'succeeded' : 'failed', safeFailure: success ? null : 'unavailable' });
          }
          catch (error) {
            console.warn('[provider-workflow] Completion probe failed:', error instanceof Error ? error.name : 'UnknownError',
              ...(codexTerminalLogin && error instanceof ProviderSettingsStoreError ? [error.code] : []));
            if (!codexTerminalLogin || !completionAbort.signal.aborted) publish({ state: 'failed', safeFailure: 'unavailable' });
          }
        };
        try {
          stream = options.terminal.attach({ ref: ref!, expectedIncarnation: incarnation, viewerId: `workflow-${randomUUID()}`, mode: 'soft', size: { cols: 100, rows: 30 },
            onFrame(frame) {
              if (stopped)
                return;
              if (frame.type === 'output' || frame.type === 'snapshot') {
                buffer = (buffer + (frame.type === 'output' ? frame.data : frame.ansi)).slice(-16384);
                if (request.kind === 'login' && harness.harness === 'codex') {
                  const code = extractProviderDeviceCode(buffer);
                  if (code)
                    publish(code);
                }
              }
              if (frame.type === 'exit' && !finishTask) {
                // An attachment/client exit cannot supply the inner login's code.
                if (codexTerminalLogin) void commandCompletion?.check();
                else finishTask = finish(frame.exitCode);
              }
            },
            onClose() { void failStream(); },
            onError(error) { console.warn('[provider-workflow] Terminal stream failed:', error.name); void failStream(); },
          });
        }
        catch (error) {
          await terminate();
          throw error;
        }
        if (codexTerminalLogin) {
          commandCompletion = observeNativeCommandCompletion({
            read: () => {
              // Result reads do not renew the separate viewer lease. Keep this
              // exact attachment alive while the human completes browser OAuth.
              stream?.send({ type: 'ping', terminalRef: ref! });
              return options.terminal.getCommandResult!(ref!, incarnation!);
            },
            active: () => !stopped && !cancelling && !completionAbort.signal.aborted,
            onExited: async code => { finishTask ??= finish(code); await finishTask; },
          });
        }
        const expire = () => {
          if (stopped)
            return;
          if (cancelling) {
            timer = setTimeout(expire, 30000);
            timer.unref();
            return;
          }
          cancelling = true;
          completionAbort.abort();
          commandCompletion?.stop();
          void terminate().then(() => { stopped = true; buffer = ''; stream?.close(); publish({ state: 'expired', safeFailure: 'expired' }); })
            .catch((error: unknown) => {
            publish({ safeFailure: 'unavailable' });
            console.warn('[provider-workflow] Expiry cleanup unavailable:', error instanceof Error ? error.name : 'UnknownError');
            timer = setTimeout(expire, 30000);
            timer.unref();
          })
            .finally(() => { cancelling = false; });
        };
        if (!stopped) {
          timer = setTimeout(expire, 600000);
          timer.unref();
        }
        return { terminalSessionId: `${ref!.workspaceId}:${ref!.tabId}`, cancel: cancelCommand };
      },
    } satisfies ProviderWorkflowAdapter;
  }));
}
async function nativeHostControl() {
  const path = '/opt/matrix/bin/matrix-agent-runtime-control';
  let available = false;
  try {
    const file = await lstat(path);
    available = file.isFile() && !file.isSymbolicLink() && await realpath(path) === path;
  }
  catch (error) {
    if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn('[provider-workflow] Host control unavailable:', error instanceof Error ? error.name : 'UnknownError');
  }
  return { available, async run(action: 'cancel-install', harness: 'hermes' | 'openclaw') { await promisify(execFile)('sudo', ['-n', path, action, harness], { timeout: 30000, maxBuffer: 4096, encoding: 'utf8', windowsHide: true }); } };
}

/** Keep independent native drains running even when one writer cannot be reaped. */
export async function closeNativeProviderWorkflowConnections(close: readonly (() => Promise<void>)[]): Promise<void> {
  await Promise.all(close.map(async drain => {
    try { await drain(); }
    catch (error) { console.warn('[provider-workflow] Native shutdown drain unavailable:', error instanceof Error ? error.name : 'UnknownError'); }
  }));
}
