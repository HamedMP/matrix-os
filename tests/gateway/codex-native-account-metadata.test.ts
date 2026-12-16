import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasNativeAccountCredentialIdentity, nativeAccountPrincipalFingerprint, sameBoundNativeAccountPrincipal, verifyNativeAccountMetadata } from "../../packages/gateway/src/ai-providers/native-account-metadata-binding.js";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { CODEX_IDENTITY_REUSE_MAX_MS, createCodexNativeAccountMetadataReader, normalizeCodexNativeAccountMetadata } from "../../packages/gateway/src/ai-providers/codex-native-account-metadata.js";
import { createChatSendTimer } from "../../packages/gateway/src/chat/send-timing.js";
import { createDefaultProviderCliAccountLifecycleCoordinator } from "../../packages/gateway/src/ai-providers/provider-cli-account-lifecycle.js";
import { createNativeProviderProfileGuard } from "../../packages/gateway/src/ai-providers/native-provider-profile-guard.js";
const now = new Date("2026-10-02T08:00:00Z");
const account = { account: { type: "chatgpt", email: "owner@example.test", planType: "plus", secret: "never-return" } };
const limits = { rateLimits: { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1790931600 } } };
describe("native Codex account metadata", () => {
  it("allowlists identity and authoritative quota without secrets", () => {
    const value = normalizeCodexNativeAccountMetadata(account, limits, now);
    expect(value).toMatchObject({ accountLabel: "owner@example.test", connectionDetails: { email: "owner@example.test", planName: "ChatGPT Plus" }, usage: { kind: "subscription_allowance", usedBasisPoints: 2500, authority: "provider_allowance" } });
    expect(JSON.stringify(value)).not.toContain("never-return");
  });
  it("keeps identity when allowance is unavailable and does not echo an unknown plan", () => {
    expect(normalizeCodexNativeAccountMetadata(account, undefined, now)).toMatchObject({ connectionDetails: { email: "owner@example.test", planName: "ChatGPT Plus" } });
    const unknown = normalizeCodexNativeAccountMetadata({ account: { type: "chatgpt", email: "owner@example.test", planType: "private-token-secret" } }, undefined, now);
    expect(unknown).toMatchObject({ connectionDetails: { email: "owner@example.test" } });
    expect(JSON.stringify(unknown)).not.toContain("private-token-secret");
  });
  it.each([0, 100])("preserves real %i percent", usedPercent => {
    expect(normalizeCodexNativeAccountMetadata(account, { rateLimits: { primary: { ...limits.rateLimits.primary, usedPercent } } }, now)?.usage?.usedBasisPoints).toBe(usedPercent * 100);
  });
  it.each([null, -1, 101, "25", Number.NaN])("rejects invalid quota %s", usedPercent => {
    expect(normalizeCodexNativeAccountMetadata(account, { rateLimits: { primary: { ...limits.rateLimits.primary, usedPercent } } }, now)?.usage).toBeUndefined();
  });
  it("does not take unrelated product limits when a keyed map exists", () => {
    expect(normalizeCodexNativeAccountMetadata(account, { ...limits, rateLimitsByLimitId: { other: limits.rateLimits } }, now)?.usage).toBeUndefined();
  });
  it("API keys never inherit ChatGPT quota or identity", () => {
    expect(normalizeCodexNativeAccountMetadata({ account: { type: "apiKey", email: "wrong@example.test" } }, limits, now)).toMatchObject({ accountLabel: "API key", authMethod: "api_key" });
    expect(normalizeCodexNativeAccountMetadata({ account: { type: "apiKey" } }, limits, now)?.usage).toBeUndefined();
  });
  it("rejects unsafe identity instead of echoing arbitrary native strings", () => {
    expect(normalizeCodexNativeAccountMetadata({ account: { type: "chatgpt", email: "/private/secret" } }, limits, now)).toBeNull();
  });
  function fixture(changed = false, quotaFails = false, accountResult: unknown = account, notification?: "initial" | "during_quota" | "late_initial", retry?: { account: unknown; limits: unknown; finalAccount?: unknown }, omitId?: number, backend?: string, quotaResult: unknown = limits, responseDelayMs = 0) {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => { queueMicrotask(() => child.emit("close")); return true; }) });
    const methods: unknown[] = [];
    child.stdin.on("data", chunk => {
      const request = JSON.parse(chunk.toString()); methods.push(request);
      if (!request.id || request.id === omitId) return;
      const result = request.method === "config/read" ? { config: { cli_auth_credentials_store: backend } } : request.id >= 5 && retry
        ? request.method === "account/rateLimits/read" ? retry.limits : request.id === 7 ? retry.finalAccount ?? retry.account : retry.account
        : request.id === 1 ? {} : request.method === "account/rateLimits/read" ? quotaResult : changed && request.id === 4 ? { account: { type: "chatgpt", email: "other@example.test" } } : accountResult;
      const respond = () => {
        if (notification === "initial" && request.id === 2 || notification === "during_quota" && request.method === "account/rateLimits/read" || notification === "late_initial" && request.id === 3)
          child.stdout.write(JSON.stringify({ method: "account/updated", params: { authMode: "chatgpt", planType: "plus" } }) + "\n");
        child.stdout.write(JSON.stringify(request.id === 3 && quotaFails ? { id: 3, error: { message: "private-token" } } : { id: request.id, result }) + "\n");
        if (notification === "late_initial" && request.id === 3) child.stdout.write(JSON.stringify({ id: 4, result: accountResult }) + "\n");
      };
      if (responseDelayMs) setTimeout(respond, responseDelayMs);
      else queueMicrotask(respond);
    });
    const spawnProcess = vi.fn(() => child as never);
    return { child, methods, spawnProcess };
  }
  it("reads fresh Chat identity without waiting for optional quota", async () => {
    const f = fixture(false, false, account, undefined, undefined, 3, "file");
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, timeoutMs: 30, spawnProcess: f.spawnProcess, readCredentialFileProof: async () => "stable-proof" });
    const value = await reader({ includeUsage: false });
    expect(value?.authMethod).toBe("terminal");
    expect(f.methods).not.toContainEqual(expect.objectContaining({ method: "account/rateLimits/read" }));
    expect(value?.usage).toBeUndefined();
  });
  it("retains independently checked identity when optional quota never responds", async () => {
    const f = fixture(false, false, account, undefined, undefined, 3, "file");
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, timeoutMs: 40, spawnProcess: f.spawnProcess, readCredentialFileProof: async () => "stable-proof" });
    expect(await reader()).toMatchObject({ authMethod: "terminal", accountLabel: "owner@example.test" });
    expect(f.methods).toContainEqual(expect.objectContaining({ method: "account/rateLimits/read" }));
    expect(f.methods).toContainEqual({ id: 4, method: "account/read", params: { refreshToken: false } });
  });
  it("distinguishes a confirmed missing account from a failed identity observation", async () => {
    const signedOut = fixture(false, false, { account: null });
    const timedOut = fixture(false, false, account, undefined, undefined, 2);
    const read = (spawnProcess: typeof signedOut.spawnProcess) => createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, timeoutMs: 20, spawnProcess });
    expect(await read(signedOut.spawnProcess).observeIdentity!()).toEqual({ state: "signed_out", metadata: null });
    expect(await read(timedOut.spawnProcess).observeIdentity!()).toEqual({ state: "unavailable", metadata: null });
  });
  it("classifies a private credential replacement as changed rather than checking", async () => {
    const f = fixture(false, false, account, undefined, undefined, undefined, "file");
    let reads = 0;
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess, readCredentialFileProof: async () => ++reads <= 2 ? "first-proof" : "changed-proof" });
    expect(await reader.observeIdentity!()).toEqual({ state: "changed", metadata: null });
  });
  it.each(["signed_out", "changed"] as const)("retains confirmed %s from the final private revalidation", async state => {
    const first = fixture(false, false, account, undefined, undefined, undefined, "file");
    const nextAccount = state === "signed_out" ? { account: null } : { account: { type: "chatgpt", email: "changed@example.test", planType: "plus" } };
    const current = fixture(false, false, nextAccount, undefined, undefined, undefined, "file");
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now,
      spawnProcess: vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess), readCredentialFileProof: async () => "stable-private-proof" });
    const observation = await reader.observeIdentity!();
    expect(observation.state).toBe("observed");
    expect(await verifyNativeAccountMetadata(observation.metadata)).toBeNull();
    expect(reader.identityFailureState!(observation.metadata!)).toBe(state);
  });
  it.each(["file", "keyring", "auto", undefined])("requires credential-specific API-key proof for destructive lifecycle with %s backend", async backend => {
    const f = fixture(false, false, { account: { type: "apiKey" } }, undefined, undefined, undefined, backend);
    const read = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, spawnProcess: f.spawnProcess, readCredentialFileProof: async () => "synthetic-specific-key-proof" });
    const metadata = await read();
    expect(metadata?.authMethod).toBe("api_key"); // Type remains useful for display.
    const run = vi.fn(async () => ({ stdout: "", stderr: "" }));
    const guard = createNativeProviderProfileGuard({ homePath: "/runtime/home", registry: { listProfileSessions: async () => [], get: async () => { throw new Error("no session"); }, observeAgentLiveness: async () => "stopped" } });
    const lifecycle = createDefaultProviderCliAccountLifecycleCoordinator({ homePath: "/runtime/home", enabledHarnesses: ["codex"], profileGuard: guard, run });
    const actions = lifecycle.supportedActions({ id: "owner_codex", providerId: "openai", authMethod: "api_key", accessSourceId: "owner_openai_profile", driverId: "codex", harness: "codex", installState: "installed", authenticated: true, driverAccountCount: 1, nativeCodexAccount: metadata! });
    expect(actions.includes("logout_account")).toBe(backend === "file");
    expect(run).not.toHaveBeenCalled();
  });
  it("projects the official missing-id reply using the actual bounded file proof", async () => {
    const home = await mkdtemp(join(tmpdir(), "codex-reader-file-"));
    try {
      await mkdir(join(home, ".codex"), { mode: 0o700 });
      await writeFile(join(home, ".codex/auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "private-fixture-access", refresh_token: "private-fixture-refresh" } }), { mode: 0o600 });
      const first = fixture(false, false, account, undefined, undefined, undefined, "file");
      const current = fixture(false, false, account, undefined, undefined, undefined, "file");
      const value = await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: home, environment: { HOME: home }, now: () => now,
        spawnProcess: vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess) })();
      expect(await verifyNativeAccountMetadata(value)).toBe(value);
      expect(value?.connectionDetails?.planName).toBe("ChatGPT Plus");
      expect(value?.usage?.usedBasisPoints).toBe(2500);
      expect(first.methods).toContainEqual({ id: 8, method: "config/read", params: { includeLayers: false, cwd: home } });
      expect(JSON.stringify(value)).not.toMatch(/private-fixture|credentialProof|digest/);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
  it("rejects a same-presentation credential switch between spawn and effective config observation", async () => {
    let proof = "spawn-principal";
    const f = fixture(false, false, account, undefined, undefined, undefined, "file");
    const spawnProcess = vi.fn(() => { proof = "replacement-principal"; return f.spawnProcess(); });
    const value = await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess,
      readCredentialFileProof: async () => proof })();
    expect(value).toBeNull();
  });
  it("binds the official missing-id ChatGPT reply to a file-backed private credential proof", async () => {
    const first = fixture(false, false, account, undefined, undefined, undefined, "file");
    const current = fixture(false, false, account, undefined, undefined, undefined, "file");
    const readCredentialFileProof = vi.fn(async () => "private-proof-credential");
    const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess);
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home", CODEX_HOME: "/selected/profile" }, now: () => now, spawnProcess, readCredentialFileProof });
    const value = await reader();
    expect(await verifyNativeAccountMetadata(value)).toBe(value);
    expect(value?.usage?.usedBasisPoints).toBe(2500);
    expect(readCredentialFileProof).toHaveBeenCalledTimes(7);
    expect(current.methods).not.toContainEqual(expect.objectContaining({ method: "account/rateLimits/read" }));
    expect(JSON.stringify(value)).not.toContain("private-proof");
  });
  it("rejects same-presentation credentials switched after the full metadata read", async () => {
    let proof = "old-private-credential";
    const first = fixture(false, false, account, undefined, undefined, undefined, "file");
    const current = fixture(false, false, account, undefined, undefined, undefined, "file");
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now,
      spawnProcess: vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess), readCredentialFileProof: async () => proof });
    const value = await reader();
    expect(value?.usage).toBeDefined(); proof = "replacement-private-credential";
    expect(await verifyNativeAccountMetadata(value)).toBeNull();
  });
  it("drops a credential switch during quota even when account labels remain identical", async () => {
    let calls = 0;
    const f = fixture(false, false, account, undefined, undefined, undefined, "file");
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess,
      readCredentialFileProof: async () => ++calls <= 2 ? "old" : "new" });
    expect(await reader()).toBeNull();
  });
  it.each(["keyring", "auto", undefined])("never borrows a stale file when effective backend is %s", async backend => {
    const f = fixture(false, false, account, undefined, undefined, undefined, backend);
    const readCredentialFileProof = vi.fn(async () => "stale-file-proof");
    const value = await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess, readCredentialFileProof })();
    expect(await verifyNativeAccountMetadata(value)).toBeNull();
    expect(readCredentialFileProof).toHaveBeenCalledTimes(1);
  });
  it("verifies the exact selected native principal after the metadata helper exits, without quota or token refresh", async () => {
    const first = fixture(false, false, { account: { ...account.account, id: "private-old-id" } });
    const current = fixture(false, false, { account: { ...account.account, id: "private-new-id" } });
    const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess);
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home", CODEX_HOME: "/selected/profile" }, now: () => now, spawnProcess });
    const value = await reader();
    expect(value?.usage).toBeDefined();
    expect(await verifyNativeAccountMetadata(value)).toBeNull();
    expect(current.methods).not.toContainEqual(expect.objectContaining({ method: "account/rateLimits/read" }));
    expect(spawnProcess.mock.calls[1]?.[2]?.env.CODEX_HOME).toBe("/selected/profile");
    expect(JSON.stringify(value)).not.toContain("private-old-id");
  });
  it("coalesces current principal reads without transferring proof across observations", async () => {
    let clock = now;
    const first = fixture(false, false, { account: { ...account.account, id: "old-private-id" } });
    const second = fixture(false, false, { account: { ...account.account, id: "new-private-id" } });
    const current = fixture(false, false, { account: { ...account.account, id: "old-private-id" } });
    const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(second.spawnProcess).mockImplementationOnce(current.spawnProcess);
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => clock, spawnProcess });
    const old = await reader(); clock = new Date(now.getTime() + 6000); const newer = await reader();
    const [oldVerified, newVerified] = await Promise.all([verifyNativeAccountMetadata(old), verifyNativeAccountMetadata(newer)]);
    expect(oldVerified).toBe(old);
    expect(newVerified).toBeNull();
    expect(spawnProcess).toHaveBeenCalledTimes(3);
    expect(current.methods).not.toContainEqual(expect.objectContaining({ method: "account/rateLimits/read" }));
    expect(JSON.stringify([old, newer])).not.toContain("private-id");
  });
  it("fails closed when native account/read lacks exact principal proof", async () => {
    const f = fixture();
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess });
    expect(await verifyNativeAccountMetadata(await reader())).toBeNull();
    expect(f.spawnProcess).toHaveBeenCalledTimes(1);
  });
  it("revalidates API-key class without borrowing ChatGPT identity or quota", async () => {
    const first = fixture(false, false, { account: { type: "apiKey" } });
    const current = fixture(false, false, { account: { type: "apiKey" } });
    const changed = fixture(false, false, { account: { ...account.account, id: "private-id" } });
    const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess).mockImplementationOnce(changed.spawnProcess);
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess });
    const value = await reader();
    expect(await verifyNativeAccountMetadata(value)).toEqual({ accountLabel: "API key", authMethod: "api_key", checkedAt: now.toISOString(), staleAfter: new Date(now.getTime() + 30000).toISOString() });
    expect(await verifyNativeAccountMetadata(value)).toBeNull();
    expect([...first.methods, ...current.methods, ...changed.methods]).not.toContainEqual(expect.objectContaining({ method: "account/rateLimits/read" }));
  });
  it("keeps a proved ChatGPT principal and allowance without exposing its native ID", async () => {
    const first = fixture(false, false, { account: { ...account.account, id: "private-current-id" } });
    const current = fixture(false, false, { account: { ...account.account, id: "private-current-id" } });
    const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess);
    const value = await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess })();
    expect(await verifyNativeAccountMetadata(value)).toBe(value);
    expect(value?.usage?.usedBasisPoints).toBe(2500);
    expect(JSON.stringify(value)).not.toContain("private-current-id");
  });
  it.each([4])("drops identity when sequence times out before final equality (id %i)", async omitId => {
    const f = fixture(false, false, account, undefined, undefined, omitId);
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, timeoutMs: 10, now: () => now, spawnProcess: f.spawnProcess });
    expect(await reader()).toBeNull();
  });
  it("keeps rapid disable/enable reads coherent via fresh private identity-only verification", async () => {
    const children = Array.from({ length: 4 }, () => fixture(false, false, account, undefined, undefined, undefined, "file"));
    const spawnProcess = vi.fn(); children.forEach(child => spawnProcess.mockImplementationOnce(child.spawnProcess));
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess, readCredentialFileProof: async () => "private-profile-proof" });
    const first = await reader();
    const [disabled, duplicate] = await Promise.all([reader(), reader()]);
    expect(disabled).toBe(first); expect(duplicate).toBe(first);
    expect(await verifyNativeAccountMetadata(disabled)).toBe(first);
    expect(await reader()).toBe(first);
    expect(first?.usage?.usedBasisPoints).toBe(2500);
    expect(spawnProcess).toHaveBeenCalledTimes(4);
    children.slice(1).forEach(child => expect(child.methods).not.toContainEqual(expect.objectContaining({ method: "account/rateLimits/read" })));
    expect(JSON.stringify(first)).not.toContain("private-profile-proof");
  });
  it('timestamps identity at final RPC receipt rather than later private file work', async () => {
    let clock = now; let calls = 0;
    const f = fixture(false, false, account, undefined, undefined, undefined, 'file');
    const reader = createCodexNativeAccountMetadataReader({ executable: 'codex', cwd: '/runtime/home', environment: { HOME: '/runtime/home' }, now: () => clock, spawnProcess: f.spawnProcess,
      readCredentialFileProof: async () => { if (++calls === 3) clock = new Date(now.getTime() + 500); return 'original-private-proof'; } });
    expect(await reader()).toMatchObject({ checkedAt: now.toISOString(), staleAfter: new Date(now.getTime() + 30_000).toISOString() });
  });
  it("finishes a slow successful overlapping identity check within the unchanged final budget", async () => {
    const clockStartedAt = Date.now();
    try {
      const native = { account: { ...account.account, id: 'private-principal' } };
      const first = fixture(false, false, native);
      const slow = () => {
        const f = fixture(false, false, native, undefined, undefined, undefined, undefined, limits, 975);
        f.child.kill.mockImplementation(() => { setTimeout(() => f.child.emit('close'), 200); return true; });
        return f;
      };
      const current = slow(); const redundant = slow();
      const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess).mockImplementationOnce(redundant.spawnProcess);
      const reader = createCodexNativeAccountMetadataReader({ executable: 'codex', cwd: '/runtime/home', environment: { HOME: '/runtime/home' }, now: () => new Date(now.getTime() + Date.now() - clockStartedAt), spawnProcess, readCredentialFileProof: async () => null });
      const value = await reader();
      vi.useFakeTimers();
      const cooldown = reader();
      const final = verifyNativeAccountMetadata(value);
      await vi.advanceTimersByTimeAsync(8300);
      expect(await cooldown).toBe(value); expect(await final).toBe(value);
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      expect(current.methods).not.toContainEqual(expect.objectContaining({ method: 'account/rateLimits/read' }));
    } finally { vi.useRealTimers(); }
  });
  it.each([[false, false], [true, false], [false, true], [true, true]] as const)('requires fresh keyring RPC for pre-entry cleanup (changed=%s, same-ms=%s)', async (changed, sameMillisecond) => {
    let clock = now;
    let release!: () => void; let sampled!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const cleanup = new Promise<void>(resolve => { sampled = resolve; });
    const native = { account: { ...account.account, id: 'original-private-principal' } };
    const first = fixture(false, false, native, undefined, undefined, undefined, 'keyring');
    const current = fixture(false, false, native, undefined, undefined, undefined, 'keyring');
    current.child.kill.mockImplementation(() => { sampled(); void gate.then(() => current.child.emit('close')); return true; });
    const fresh = fixture(false, false, changed ? { account: { ...account.account, id: 'replacement-private-principal' } } : native, undefined, undefined, undefined, 'keyring');
    const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess).mockImplementationOnce(fresh.spawnProcess);
    const reader = createCodexNativeAccountMetadataReader({ executable: 'codex', cwd: '/runtime/home', environment: { HOME: '/runtime/home' }, now: () => clock, spawnProcess, readCredentialFileProof: async () => null });
    const value = await reader(); const cooldown = reader(); await cleanup;
    if (!sameMillisecond) clock = new Date(now.getTime() + 1);
    const final = verifyNativeAccountMetadata(value); release();
    expect(await cooldown).toBe(value); expect(await final).toBe(changed ? null : value);
    expect(spawnProcess).toHaveBeenCalledTimes(3);
    expect(fresh.methods).not.toContainEqual(expect.objectContaining({ method: 'account/rateLimits/read' }));
  });
  it.each([false, true])("coalesces overlapping identity verification with final file-proof handoff (changed=%s)", async changed => {
    let clock = now;
    let calls = 0;
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { started = resolve; });
    const children = Array.from({ length: 3 }, () => fixture(false, false, account, undefined, undefined, undefined, "file"));
    const spawnProcess = vi.fn(); children.forEach(child => spawnProcess.mockImplementationOnce(child.spawnProcess));
    const reader = createCodexNativeAccountMetadataReader({ executable: 'codex', cwd: '/runtime/home', environment: { HOME: '/runtime/home' }, now: () => clock, spawnProcess,
      readCredentialFileProof: async () => {
        const call = ++calls;
        if (call === 4) { started(); await gate; clock = new Date(now.getTime() + 1); }
        return changed && call >= 7 ? 'replacement-private-proof' : 'original-private-proof';
      } });
    const value = await reader();
    const cooldown = reader(); await entered;
    const final = verifyNativeAccountMetadata(value); release();
    expect(await cooldown).toBe(value);
    expect(await final).toBe(changed ? null : value);
    expect(spawnProcess).toHaveBeenCalledTimes(2);
    children.slice(1).forEach(child => expect(child.methods).not.toContainEqual(expect.objectContaining({ method: 'account/rateLimits/read' })));
    expect(JSON.stringify(value)).not.toContain('private-proof');
  });
  it.each(['expired', 'changed'] as const)("does not revive %s evidence after an overlapping cooldown read fails", async reason => {
    let clock = now;
    let calls = 0;
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { started = resolve; });
    const children = Array.from({ length: 2 }, () => fixture(false, false, account, undefined, undefined, undefined, 'file'));
    const spawnProcess = vi.fn(); children.forEach(child => spawnProcess.mockImplementationOnce(child.spawnProcess));
    const reader = createCodexNativeAccountMetadataReader({ executable: 'codex', cwd: '/runtime/home', environment: { HOME: '/runtime/home' }, now: () => clock, spawnProcess,
      readCredentialFileProof: async () => {
        const call = ++calls;
        if (call === 4) { started(); await gate; if (reason === 'expired') clock = new Date(now.getTime() + 30_000); }
        return reason === 'changed' && call >= 4 ? 'replacement-private-proof' : 'original-private-proof';
      } });
    const value = await reader(); const cooldown = reader(); await entered;
    const final = verifyNativeAccountMetadata(value); release();
    expect(await cooldown).toBeNull(); expect(await final).toBeNull();
    expect(spawnProcess).toHaveBeenCalledTimes(2);
    expect(children[1]!.methods).not.toContainEqual(expect.objectContaining({ method: 'account/rateLimits/read' }));
  });
  it("invalidates cooldown reuse on same-presentation credential replacement", async () => {
    let proof = "old-private-proof";
    const children = [fixture(false, false, account, undefined, undefined, undefined, "file"), fixture(false, false, account, undefined, undefined, undefined, "file")];
    const spawnProcess = vi.fn(); children.forEach(child => spawnProcess.mockImplementationOnce(child.spawnProcess));
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess, readCredentialFileProof: async () => proof });
    await reader(); proof = "new-private-proof";
    expect(await reader()).toBeNull(); expect(await reader()).toBeNull();
    expect(spawnProcess).toHaveBeenCalledTimes(2);
  });
  it("does not reuse metadata from a future clock", async () => {
    let clock = now;
    const f = fixture(false, false, { account: { ...account.account, id: "private-principal" } });
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => clock, spawnProcess: f.spawnProcess });
    await reader(); clock = new Date(now.getTime() - 1);
    expect(await reader()).toBeNull(); expect(f.spawnProcess).toHaveBeenCalledOnce();
  });
  it("drops cooldown quota once its original allowance reset is reached", async () => {
    let clock = now;
    const quota = { rateLimits: { primary: { ...limits.rateLimits.primary, resetsAt: Math.floor(now.getTime() / 1000) + 1 } } };
    const f = fixture(false, false, { account: { ...account.account, id: "private-principal" } }, undefined, undefined, undefined, undefined, quota);
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => clock, spawnProcess: f.spawnProcess });
    const value = await reader(); expect(value?.usage?.resetsAt).toBe(new Date(now.getTime() + 1000).toISOString());
    clock = new Date(now.getTime() + 1000);
    expect(await reader()).toBeNull(); expect(f.spawnProcess).toHaveBeenCalledOnce();
  });
  it("drops an observation whose quota resets while cooldown verification waits", async () => {
    let clock = now;
    const quota = { rateLimits: { primary: { ...limits.rateLimits.primary, resetsAt: Math.floor(now.getTime() / 1000) + 1 } } };
    const native = { account: { ...account.account, id: 'private-principal' } };
    const first = fixture(false, false, native, undefined, undefined, undefined, undefined, quota);
    const current = fixture(false, false, native);
    const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(() => { clock = new Date(now.getTime() + 1000); return current.spawnProcess(); });
    const reader = createCodexNativeAccountMetadataReader({ executable: 'codex', cwd: '/runtime/home', environment: { HOME: '/runtime/home' }, now: () => clock, spawnProcess });
    expect(await reader()).not.toBeNull(); expect(await reader()).toBeNull();
    expect(spawnProcess).toHaveBeenCalledTimes(2);
  });
  it('invalidates file proof failure at the final handoff without retaining identity', async () => {
    let calls = 0;
    const first = fixture(false, false, account, undefined, undefined, undefined, 'file');
    const current = fixture(false, false, account, undefined, undefined, undefined, 'file');
    const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const reader = createCodexNativeAccountMetadataReader({ executable: 'codex', cwd: '/runtime/home', environment: { HOME: '/runtime/home' }, now: () => now, spawnProcess,
        readCredentialFileProof: async () => { if (++calls === 7) throw new Error('private-handoff-failure'); return 'original-private-proof'; } });
      const value = await reader(); expect(await verifyNativeAccountMetadata(value)).toBeNull();
      expect(await reader()).toBeNull(); expect(spawnProcess).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(warning.mock.calls)).not.toContain('private-handoff-failure');
    } finally { warning.mockRestore(); }
  });
  it("invalidates retained evidence when private verification throws without exposing details", async () => {
    let calls = 0;
    const f = fixture(false, false, account, undefined, undefined, undefined, "file");
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess,
        readCredentialFileProof: async () => { if (++calls > 3) throw new Error('private-credential-details'); return 'private-proof'; } });
      const value = await reader(); expect(await verifyNativeAccountMetadata(value)).toBeNull();
      expect(await reader()).toBeNull(); expect(f.spawnProcess).toHaveBeenCalledOnce();
      expect(JSON.stringify(warning.mock.calls)).not.toContain('private-credential-details');
    } finally { warning.mockRestore(); }
  });
  it("discards a prior observation after a failed new full read", async () => {
    let clock = now;
    const first = fixture(false, false, { account: { ...account.account, id: "private-principal" } });
    const failed = fixture(false, false, { account: null });
    const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(failed.spawnProcess);
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => clock, spawnProcess });
    expect(await reader()).not.toBeNull(); clock = new Date(now.getTime() + 5000);
    expect(await reader()).toBeNull(); expect(await reader()).toBeNull();
    expect(spawnProcess).toHaveBeenCalledTimes(2);
  });
  it("revalidates only API-key class during cooldown without borrowing identity or quota", async () => {
    const first = fixture(false, false, { account: { type: "apiKey" } });
    const current = fixture(false, false, { account: { type: "apiKey" } });
    const spawnProcess = vi.fn().mockImplementationOnce(first.spawnProcess).mockImplementationOnce(current.spawnProcess);
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess });
    const value = await reader(); expect(await reader()).toBe(value);
    expect(value?.authMethod).toBe('api_key'); expect(value?.usage).toBeUndefined(); expect(value?.connectionDetails).toBeUndefined();
    for (const f of [first, current]) expect(f.methods).not.toContainEqual(expect.objectContaining({ method: "account/rateLimits/read" }));
  });
  it("returns unavailable during cooldown instead of delaying another read", async () => {
    const f = fixture();
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess });
    await reader();
    expect(await Promise.race([reader(), new Promise(resolve => setTimeout(() => resolve("delayed"), 20))])).toBeNull();
    expect(f.spawnProcess).toHaveBeenCalledTimes(1);
  });
  it("uses only the supplied runtime and refreshToken false; exits child", async () => {
    const f = fixture();
    const reader = createCodexNativeAccountMetadataReader({ executable: "/runtime/bin/codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home", CODEX_HOME: "/runtime/codex", OPENAI_API_KEY: "operator-key-never-use" }, now: () => now, spawnProcess: f.spawnProcess });
    expect(await reader()).toMatchObject({ accountLabel: "owner@example.test" });
    expect(f.spawnProcess.mock.calls[0]).toMatchObject(["/runtime/bin/codex", ["app-server", "--stdio"], { env: { HOME: "/runtime/home", CODEX_HOME: "/runtime/codex" } }]);
    expect(f.spawnProcess.mock.calls[0]).not.toEqual(expect.arrayContaining([expect.objectContaining({ env: expect.objectContaining({ OPENAI_API_KEY: "operator-key-never-use" }) })]));
    expect(f.methods).toContainEqual({ id: 2, method: "account/read", params: { refreshToken: false } });
    expect(f.child.kill).toHaveBeenCalledWith("SIGTERM");
  });
  it("reads identity and quota after the real native initialization account notification", async () => {
    const f = fixture(false, false, account, "initial");
    const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess });
    expect(await reader()).toMatchObject({ accountLabel: "owner@example.test", usage: { usedBasisPoints: 2500 } });
    expect(f.methods).toContainEqual({ id: 4, method: "account/read", params: { refreshToken: false } });
  });
  it("still discards quota when an account notification arrives after the identity baseline", async () => {
    const f = fixture(false, false, account, "during_quota");
    expect(await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess })()).toBeNull();
  });
  it("restarts a bounded metadata sequence when the initial native notification arrives late", async () => {
    const f = fixture(false, false, account, "late_initial");
    const value = await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess })();
    expect(value).toMatchObject({ accountLabel: "owner@example.test", usage: { usedBasisPoints: 2500 } });
    expect(f.methods).toContainEqual({ id: 5, method: "account/read", params: { refreshToken: false } });
    expect(f.methods).toContainEqual({ id: 6, method: "account/rateLimits/read", params: {} });
    expect(f.methods).toContainEqual({ id: 7, method: "account/read", params: { refreshToken: false } });
    expect(f.spawnProcess).toHaveBeenCalledOnce();
  });
  it("ignores stale prior-sequence identity and quota when retry observes another account", async () => {
    const freshAccount = { account: { type: "chatgpt", email: "fresh@example.test", id: "fresh-principal" } };
    const freshLimits = { rateLimits: { primary: { ...limits.rateLimits.primary, usedPercent: 73 } } };
    const f = fixture(false, false, account, "late_initial", { account: freshAccount, limits: freshLimits });
    const value = await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess })();
    expect(value).toMatchObject({ accountLabel: "fresh@example.test", usage: { usedBasisPoints: 7300 } });
    expect(JSON.stringify(value)).not.toContain("owner@example.test");
    expect(JSON.stringify(value)).not.toContain("never-return");
  });
  it("rejects another principal change during the restarted quota sequence", async () => {
    const f = fixture(false, false, account, "late_initial", { account: { account: { type: "chatgpt", email: "fresh@example.test" } }, limits,
      finalAccount: { account: { type: "chatgpt", email: "third@example.test" } } });
    expect(await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess })()).toBeNull();
  });
  it("never carries old subscription identity or quota into an API-key retry", async () => {
    const f = fixture(false, false, account, "late_initial", { account: { account: { type: "apiKey" } }, limits });
    const value = await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, spawnProcess: f.spawnProcess })();
    expect(value).toMatchObject({ accountLabel: "API key", authMethod: "api_key" });
    expect(value?.usage).toBeUndefined();
    expect(f.methods).not.toContainEqual(expect.objectContaining({ id: 6 }));
  });
  it("API-key metadata skips the subscription allowance request", async () => {
    const f = fixture(false, false, { account: { type: "apiKey" } } as never);
    const value = await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, spawnProcess: f.spawnProcess })();
    expect(value).toMatchObject({ authMethod: "api_key", accountLabel: "API key" });
    expect(f.methods).not.toContainEqual(expect.objectContaining({ method: "account/rateLimits/read" }));
  });
  it("keeps authoritative usage with an unknown reset rather than making it zero", () => {
    expect(normalizeCodexNativeAccountMetadata(account, { rateLimits: { primary: { ...limits.rateLimits.primary, resetsAt: null } } }, now)?.usage).toMatchObject({ usedBasisPoints: 2500, resetsAt: null });
  });
  it("drops results when the native principal changes while quota is read", async () => {
    const f = fixture(true);
    expect(await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, spawnProcess: f.spawnProcess })()).toBeNull();
  });
  it("preserves identity when allowance method is unsupported", async () => {
    const f = fixture(false, true);
    expect(await createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, spawnProcess: f.spawnProcess })()).toMatchObject({ accountLabel: "owner@example.test" });
  });
  describe("bounded admission identity reuse", () => {
    // Let a completed observation release its coalescing slot before the next call.
    const settle = () => new Promise(resolve => setImmediate(resolve));
    function reuseReader(options: { proof?: () => string; executable?: () => string | null; config?: () => string | null; clock?: () => Date; reuseMs?: number } = {}) {
      const spawnProcess = vi.fn(() => fixture(false, false, account, undefined, undefined, undefined, "file").spawnProcess());
      const reader = createCodexNativeAccountMetadataReader({ executable: "/opt/codex/bin/codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" },
        now: options.clock ?? (() => now), timeoutMs: 40, spawnProcess: spawnProcess as never, identityReuseMs: options.reuseMs ?? 30_000,
        readCredentialFileProof: async () => (options.proof ?? (() => "stable-proof"))(),
        readExecutableFingerprint: async () => (options.executable ?? (() => "codex-1"))(),
        readConfigFingerprint: async () => (options.config ?? (() => "config-1"))() });
      return { reader, spawnProcess };
    }
    it("reuses one private identity read for observe and verify within the window", async () => {
      const { reader, spawnProcess } = reuseReader();
      const first = await reader.observeIdentity!(); await settle();
      expect(first.state).toBe("observed");
      expect(await verifyNativeAccountMetadata(first.metadata)).toBe(first.metadata);
      const second = await reader({ includeUsage: false });
      expect(second).toBe(first.metadata);
      expect(await verifyNativeAccountMetadata(second)).toBe(second);
      expect(spawnProcess).toHaveBeenCalledTimes(1);
    });
    it("never reuses across a credential (login/logout) or executable version change", async () => {
      let proof = "stable-proof";
      let executable: string | null = "codex-1";
      const { reader, spawnProcess } = reuseReader({ proof: () => proof, executable: () => executable });
      const observed = await reader.observeIdentity!();
      proof = "replacement-proof";
      expect(await verifyNativeAccountMetadata(observed.metadata)).toBeNull();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      executable = "codex-2";
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(3);
      executable = null; // an unprovable executable never records or serves reuse
      await reader.observeIdentity!(); await settle();
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(5);
    });
    it("never reuses across a Codex config change (for example the credential store backend)", async () => {
      let config: string | null = "config-1";
      const { reader, spawnProcess } = reuseReader({ config: () => config });
      await reader.observeIdentity!(); await settle();
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      config = "config-keyring";
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      config = null;
      await reader.observeIdentity!(); await settle();
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(4);
    });
    it("expires after the bounded window and on explicit invalidation", async () => {
      let time = now.getTime();
      const { reader, spawnProcess } = reuseReader({ clock: () => new Date(time), reuseMs: 120_000 });
      await reader.observeIdentity!(); await settle();
      time += 29_000;
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      reader.invalidateIdentity!();
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      time += 119_000; // still inside the 120 s bound for the second proof
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      time += 1_000; // exactly at the bound: a fresh proof is required
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(3);
    });
    it("reuses an unchanged credential proof across minutes-apart sends and restamps a fresh observation", async () => {
      let time = now.getTime();
      const { reader, spawnProcess } = reuseReader({ clock: () => new Date(time), reuseMs: CODEX_IDENTITY_REUSE_MAX_MS });
      const first = await reader.observeIdentity!(); await settle();
      const principal = nativeAccountPrincipalFingerprint(first.metadata!);
      expect(principal).toMatch(/^[a-f0-9]{64}$/);
      time += 4 * 60_000; // past the 30 s observation freshness
      const later = await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      expect(later.state).toBe("observed");
      expect(later.metadata).not.toBe(first.metadata);
      expect(later.metadata).toMatchObject({ accountLabel: "owner@example.test", authMethod: "terminal", checkedAt: new Date(time).toISOString(),
        staleAfter: new Date(time + 30_000).toISOString() });
      expect(later.metadata?.usage).toBeUndefined();
      expect(nativeAccountPrincipalFingerprint(later.metadata!)).toBe(principal);
      expect(sameBoundNativeAccountPrincipal(first.metadata!, later.metadata!)).toBe(true);
      expect(hasNativeAccountCredentialIdentity(later.metadata)).toBe(true);
      // Catalog admission then execution admission verify the same reused proof without a spawn.
      expect(await verifyNativeAccountMetadata(later.metadata)).toBe(later.metadata);
      expect(await reader({ includeUsage: false })).toBe(later.metadata);
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      // The original observation stays stale; only the restamped copy is current.
      expect(await verifyNativeAccountMetadata(first.metadata)).toBeNull();
    });
    it("misses after minutes when the credential file or config changed in between", async () => {
      let time = now.getTime();
      let proof = "stable-proof";
      let config = "config-1";
      const { reader, spawnProcess } = reuseReader({ clock: () => new Date(time), reuseMs: CODEX_IDENTITY_REUSE_MAX_MS, proof: () => proof, config: () => config });
      const first = await reader.observeIdentity!(); await settle();
      time += 3 * 60_000;
      proof = "rotated-proof"; // auth.json rewritten (refresh, relogin, other account)
      const second = await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      expect(second.metadata).not.toBe(first.metadata);
      time += 3 * 60_000;
      config = "config-2";
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(3);
    });
    it("misses after explicit invalidation (login, logout, revocation) even minutes later", async () => {
      let time = now.getTime();
      const { reader, spawnProcess } = reuseReader({ clock: () => new Date(time), reuseMs: CODEX_IDENTITY_REUSE_MAX_MS });
      const first = await reader.observeIdentity!(); await settle();
      time += 2 * 60_000;
      reader.invalidateIdentity!();
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      expect(await verifyNativeAccountMetadata(first.metadata)).toBeNull();
    });
    it("never serves a reused identity that is about to go stale, so the owner Codex route stays enabled", async () => {
      // Fault: a reuse within the last milliseconds of the 30 s observation
      // went stale before projection, closing the owner's Codex route
      // (App AI reason "disabled", Chat "No AI model is ready").
      let time = now.getTime();
      const { reader, spawnProcess } = reuseReader({ clock: () => new Date(time), reuseMs: CODEX_IDENTITY_REUSE_MAX_MS });
      const first = await reader.observeIdentity!(); await settle();
      time += 30_000 - 5; // 5 ms of freshness left on the recorded observation
      const reused = await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      expect(reused.state).toBe("observed");
      expect(reused.metadata).not.toBe(first.metadata);
      time += 250; // projection and admission run moments later
      // The projector keeps the native account authenticated only while staleAfter is ahead.
      expect(Date.parse(reused.metadata!.staleAfter)).toBeGreaterThan(time);
      expect(await verifyNativeAccountMetadata(reused.metadata)).toBe(reused.metadata);
      expect(await reader({ includeUsage: false })).toBe(reused.metadata);
      expect(spawnProcess).toHaveBeenCalledTimes(1);
    });
    it("never caches a failed or signed-out observation as reusable identity", async () => {
      let time = now.getTime();
      let result: unknown = { account: null };
      const spawnProcess = vi.fn(() => fixture(false, false, result, undefined, undefined, undefined, "file").spawnProcess());
      const reader = createCodexNativeAccountMetadataReader({ executable: "/opt/codex/bin/codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" },
        now: () => new Date(time), timeoutMs: 40, spawnProcess: spawnProcess as never, identityReuseMs: CODEX_IDENTITY_REUSE_MAX_MS,
        readCredentialFileProof: async () => "stable-proof", readExecutableFingerprint: async () => "codex-1", readConfigFingerprint: async () => "config-1" });
      expect(await reader.observeIdentity!()).toEqual({ metadata: null, state: "signed_out" }); await settle();
      time += 60_000;
      expect((await reader.observeIdentity!()).metadata).toBeNull(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      result = account;
      expect((await reader.observeIdentity!()).state).toBe("observed"); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(3);
    });
    it("drops a reusable identity when a later fresh account read fails", async () => {
      let time = now.getTime();
      let result: unknown = account;
      const spawnProcess = vi.fn(() => fixture(false, false, result, undefined, undefined, undefined, "file").spawnProcess());
      const reader = createCodexNativeAccountMetadataReader({ executable: "/opt/codex/bin/codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" },
        now: () => new Date(time), timeoutMs: 40, spawnProcess: spawnProcess as never, identityReuseMs: CODEX_IDENTITY_REUSE_MAX_MS,
        readCredentialFileProof: async () => "stable-proof", readExecutableFingerprint: async () => "codex-1", readConfigFingerprint: async () => "config-1" });
      expect((await reader.observeIdentity!()).state).toBe("observed"); await settle();
      time += 60_000;
      result = { account: null }; // the ordinary usage read now fails its account proof
      expect(await reader()).toBeNull(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      result = account;
      time += 60_000;
      expect((await reader.observeIdentity!()).state).toBe("observed"); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(3);
    });
    it("notices a change to the target of a symlinked Codex config", async () => {
      const home = await mkdtemp(join(tmpdir(), "matrix-codex-config-link-"));
      try {
        await mkdir(join(home, ".codex"));
        const target = join(home, "shared-config.toml");
        await writeFile(target, 'cli_auth_credentials_store = "file"\n');
        await symlink(target, join(home, ".codex", "config.toml"));
        const spawnProcess = vi.fn(() => fixture(false, false, account, undefined, undefined, undefined, "file").spawnProcess());
        const reader = createCodexNativeAccountMetadataReader({ executable: "/opt/codex/bin/codex", cwd: home, environment: { HOME: home },
          now: () => now, timeoutMs: 40, spawnProcess: spawnProcess as never, identityReuseMs: CODEX_IDENTITY_REUSE_MAX_MS,
          readCredentialFileProof: async () => "stable-proof", readExecutableFingerprint: async () => "codex-1" });
        await reader.observeIdentity!(); await settle();
        await reader.observeIdentity!(); await settle();
        expect(spawnProcess).toHaveBeenCalledTimes(1);
        await writeFile(target, 'cli_auth_credentials_store = "keyring"\n');
        await reader.observeIdentity!(); await settle();
        expect(spawnProcess).toHaveBeenCalledTimes(2);
      } finally { await rm(home, { recursive: true, force: true }); }
    });
    it("marks admission reuse hit or miss on the active send timing without private values", async () => {
      vi.stubEnv("MATRIX_CODEX_SEND_TIMINGS", "1");
      const lines: string[] = [];
      const spy = vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => { if (args[0] === "[chat-send-timing]") lines.push(String(args[1])); });
      try {
        let time = now.getTime();
        const { reader } = reuseReader({ clock: () => new Date(time), reuseMs: CODEX_IDENTITY_REUSE_MAX_MS });
        const timer = createChatSendTimer("req_private_reuse");
        await timer.run(async () => { await reader.observeIdentity!(); await settle(); time += 5 * 60_000; await reader.observeIdentity!(); await settle(); });
        await reader.observeIdentity!(); // outside a timed send: nothing emitted
        const events = lines.map(line => JSON.parse(line) as { stage: string; result?: string });
        expect(events.filter(event => event.stage === "codex_identity_reuse").map(event => event.result)).toEqual(["miss", "hit"]);
        expect(lines.join(" ")).not.toMatch(/owner@example|private|proof/);
      } finally { spy.mockRestore(); vi.unstubAllEnvs(); }
    });
    it("keeps a single reusable entry and clamps the requested window to the upper bound", async () => {
      let time = now.getTime();
      const { reader, spawnProcess } = reuseReader({ clock: () => new Date(time), reuseMs: 60 * 60_000 });
      await reader.observeIdentity!(); await settle();
      time += CODEX_IDENTITY_REUSE_MAX_MS - 1;
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      time += 1;
      await reader.observeIdentity!(); await settle();
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      expect(CODEX_IDENTITY_REUSE_MAX_MS).toBe(10 * 60_000);
    });
    it("stays off by default so verifiers keep sampling a fresh identity", async () => {
      const spawnProcess = vi.fn(() => fixture(false, false, account, undefined, undefined, undefined, "file").spawnProcess());
      const reader = createCodexNativeAccountMetadataReader({ executable: "codex", cwd: "/runtime/home", environment: { HOME: "/runtime/home" }, now: () => now, timeoutMs: 40,
        spawnProcess: spawnProcess as never, readCredentialFileProof: async () => "stable-proof" });
      const observed = await reader.observeIdentity!();
      expect(await verifyNativeAccountMetadata(observed.metadata)).toBe(observed.metadata);
      expect(spawnProcess).toHaveBeenCalledTimes(2);
    });
  });
});
