import { createHash, randomUUID } from "node:crypto";
import { ANTIGRAVITY_INSTALLER_URL, officialInstallerCommand, type ProviderWorkflowConnectionOption, type TerminalRef } from "@matrix-os/contracts";
import { TerminalRuntimeRequestSchema, type TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import type { AntigravityCliProbe } from "../coding-agents/antigravity-cli.js";
import { terminalNativeOrdinaryCommand } from "../terminal/native-launch.js";
import type { ProviderSettingsStoreWriter } from "./provider-settings-store.js";
import { ProviderWorkflowError, ProviderWorkflowNotStartedError, type ProviderWorkflowAdapter } from "./provider-workflows.js";

export const ANTIGRAVITY_GOOGLE_OPTION_ID = "google_terminal";
const POLL_MS = 3_000;
const EXPIRY_MS = 600_000;
const CLEANUP_RETRY_MS = 30_000;
/** About an hour of retries for an ambiguous launch, then the service's own retries take over. */
const MAX_LAUNCH_CLEANUP_RETRIES = 120;

/** Exactly the Settings-qualified Google sign-in descriptor. */
export function isAntigravityGoogleOption(option: ProviderWorkflowConnectionOption | undefined): boolean {
  return option?.id === ANTIGRAVITY_GOOGLE_OPTION_ID && option.providerId === "google" && option.method === "terminal"
    && option.authKind === "subscription" && option.billingKind === "subscription"
    && option.executionKind === "native" && option.availability === "available";
}

function quote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }

/** Google's official installer into the managed prefix, the same command Terminal "+" Install shows. */
export function antigravityInstallCommand(prefix: string): string {
  return [
    `export MATRIX_NODE_PREFIX=${quote(prefix)}`,
    'export PATH="$MATRIX_NODE_PREFIX/bin:$PATH"',
    officialInstallerCommand(ANTIGRAVITY_INSTALLER_URL),
  ].join("; ");
}

/**
 * Sign in with Google: a foreground Terminal tab runs the managed `agy`, which
 * prompts for Google OAuth. agy stays in its interactive UI after sign-in, so
 * its exit proves nothing. Completion is the shared `agy models` probe
 * reporting ready. Matrix never reads agy's token files.
 */
export function createAntigravityTerminalWorkflow(input: {
  harnessInstanceId: string;
  probe: AntigravityCliProbe;
  terminal: Pick<TerminalRuntimeSocketClient, "ensureWorkspace" | "createTab" | "terminateTab" | "listWorkspaces">;
  store: ProviderSettingsStoreWriter;
}): ProviderWorkflowAdapter["start"] {
  return async ({ request, connectionOption: option, publish, registerCleanup }) => {
    if (request.harnessInstanceId !== input.harnessInstanceId || request.kind !== "login" || request.method !== "terminal"
      || !isAntigravityGoogleOption(option)) throw new ProviderWorkflowNotStartedError();
    const initial = await input.probe({ refresh: true });
    if (initial.state === "missing") throw new ProviderWorkflowNotStartedError();
    const name = `provider-workflow-native-antigravity-login-${randomUUID()}`;
    const enableKey = `connect-${createHash("sha256").update(request.idempotencyKey).digest("hex")}`;
    let ref: TerminalRef | undefined;
    let incarnation: string | undefined;
    let launched = false;
    let stopped = false;
    let cancelling = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    let completing: Promise<void> | undefined;
    const stop = () => { stopped = true; clearTimeout(pollTimer); clearTimeout(expiryTimer); };

    // Only a foreground Connect completion records new enablement intent. A
    // cancel that arrives before the write wins; once committed, success wins.
    // Returns "retry" when Settings has not projected the row yet (a slow first
    // probe can leave the driver unknown for one read); polling continues until expiry.
    const complete = async (): Promise<"settled" | "retry"> => {
      try {
        const fresh = await input.store.getSnapshot({ refresh: true });
        if (stopped || cancelling) return "settled";
        const exact = fresh.harnesses.find(row => row.id === input.harnessInstanceId && row.harness === "antigravity");
        if (!exact) return "retry";
        if (fresh.access.mode !== "writable") throw new ProviderWorkflowError("unavailable");
        if (!(exact.configuredEnabled ?? exact.enabled)) {
          await input.store.mutate({ type: "set_harness_enabled", harnessInstanceId: exact.id, enabled: true,
            expectedRevision: fresh.revision, idempotencyKey: enableKey });
        }
        if (stopped) return "settled";
        stop();
        publish({ state: "succeeded", safeFailure: null });
      } catch (error) {
        console.warn("[provider-workflow] Antigravity sign-in completion unavailable:", error instanceof Error ? error.name : "UnknownError");
        if (stopped || cancelling) return "settled";
        stop();
        publish({ state: "failed", safeFailure: "unavailable" });
      }
      return "settled";
    };
    // `completing` is set only while a completion runs, so a cancel that interrupts
    // one (and fails to close the tab) still leaves expiry free to retry cleanup.
    const runCompletion = (): Promise<void> => {
      completing ??= complete().then(outcome => {
        completing = undefined;
        if (outcome === "retry" && !stopped && !cancelling) poll();
      }, () => { completing = undefined; });
      return completing;
    };
    // Single-flight: the next probe is scheduled only after the previous one settles.
    function poll(): void {
      pollTimer = setTimeout(() => {
        if (stopped || cancelling) return;
        void input.probe({ refresh: true }).then(result => {
          if (stopped || cancelling) return;
          if (result.state === "ready") { void runCompletion(); return; }
          poll();
        }, (error: unknown) => {
          console.warn("[provider-workflow] Antigravity sign-in check unavailable:", error instanceof Error ? error.name : "UnknownError");
          if (!stopped && !cancelling) poll();
        });
      }, POLL_MS);
      pollTimer.unref?.();
    }

    const cleanup = async () => {
      cancelling = true;
      try {
        if (completing) await completing;
        // Settled: success or failure leaves the owner's signed-in agy tab running.
        if (stopped) return;
        if (!ref && launched) {
          const tab = (await input.terminal.listWorkspaces()).flatMap(workspace => workspace.tabs).find(candidate => candidate.name === name);
          // A lost launch reply plus an absent tab does not prove agy never started.
          if (!tab) throw new ProviderWorkflowError("unavailable");
          ref = { workspaceId: tab.workspaceId, tabId: tab.id };
          incarnation = tab.incarnation;
        }
        if (ref) await input.terminal.terminateTab(ref, incarnation);
        stop();
      } finally { cancelling = false; }
    };
    registerCleanup(cleanup);

    const expire = () => {
      if (stopped || completing) {
        if (!stopped) { expiryTimer = setTimeout(expire, CLEANUP_RETRY_MS); expiryTimer.unref?.(); }
        return;
      }
      if (cancelling) { expiryTimer = setTimeout(expire, CLEANUP_RETRY_MS); expiryTimer.unref?.(); return; }
      void cleanup().then(() => publish({ state: "expired", safeFailure: "expired" })).catch((error: unknown) => {
        console.warn("[provider-workflow] Antigravity sign-in expiry cleanup unavailable:", error instanceof Error ? error.name : "UnknownError");
        expiryTimer = setTimeout(expire, CLEANUP_RETRY_MS);
        expiryTimer.unref?.();
      });
    };
    const armExpiry = () => { expiryTimer = setTimeout(expire, EXPIRY_MS); expiryTimer.unref?.(); };

    if (initial.state === "ready") {
      // Already signed in: record the owner's Connect intent without a Terminal detour.
      // If Settings has not projected the row yet, keep checking without a tab until expiry.
      armExpiry();
      await runCompletion();
      return { cancel: cleanup };
    }

    try {
      const workspace = await input.terminal.ensureWorkspace();
      if (stopped || cancelling) throw new ProviderWorkflowError("unavailable");
      const tabInput = { name, cwd: "", command: terminalNativeOrdinaryCommand({ harness: "antigravity" }) };
      // A local schema rejection proves no command was sent.
      if (!TerminalRuntimeRequestSchema.safeParse({ version: 1, requestId: `req_${randomUUID().replaceAll("-", "")}`,
        operation: "CreateTab", input: { workspaceId: workspace.id, ...tabInput } }).success) throw new ProviderWorkflowNotStartedError();
      launched = true;
      const tab = await input.terminal.createTab(workspace.id, tabInput);
      ref = { workspaceId: tab.workspaceId, tabId: tab.id };
      incarnation = tab.incarnation;
      if (stopped || cancelling) throw new ProviderWorkflowError("unavailable");
    } catch (error) {
      try { await cleanup(); }
      catch (cleanupError) {
        console.warn("[provider-workflow] Antigravity ambiguous launch retained:", cleanupError instanceof Error ? cleanupError.name : "UnknownError");
        // The tab may appear once the terminal connection recovers: keep reaping it
        // on a timer instead of waiting for the owner to retry or cancel.
        const retry = (attempt: number) => {
          const timer = setTimeout(() => {
            if (stopped) return;
            void cleanup().catch((retryError: unknown) => {
              console.warn("[provider-workflow] Antigravity launch cleanup retry unavailable:", retryError instanceof Error ? retryError.name : "UnknownError");
              if (attempt < MAX_LAUNCH_CLEANUP_RETRIES) retry(attempt + 1);
            });
          }, CLEANUP_RETRY_MS);
          timer.unref?.();
        };
        retry(1);
      }
      throw error;
    }

    armExpiry();
    poll();
    return { terminalSessionId: `${ref.workspaceId}:${ref.tabId}`, cancel: cleanup };
  };
}
