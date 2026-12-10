import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, chmod, lstat, mkdir, readdir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { accountSettings, createChatSwitchWorld, switchCatalog } from "../fixtures/chat-account-switch";
import { FAKE_HARNESS_SOURCE, installQaFakeHarness, runInstaller, writeQaHandle } from "../helpers/qa-fake-harness";
import { createAgentLauncher } from "../../packages/gateway/src/agent-launcher";
import { resolveWorkspaceProviderRuntime } from "../../packages/gateway/src/coding-agents/workspace-provider-config";
import { resolveCodexNativeExecutable } from "../../packages/gateway/src/ai-providers/codex-native-terminal-command";
import { codexNativeEnvironment } from "../../packages/gateway/src/ai-providers/codex-native-environment";
import { createCodexNativeAccountMetadataReader } from "../../packages/gateway/src/ai-providers/codex-native-account-metadata";
import { nativeAccountPrincipalFingerprint } from "../../packages/gateway/src/ai-providers/native-account-metadata-binding";
import { createCodexEventBridge } from "../../packages/gateway/src/coding-agents/codex-event-bridge";
import { createCodexModelCatalogSource } from "../../packages/gateway/src/chat/codex-model-catalog";
import { buildAgentRuntimeEnvironment } from "../../packages/gateway/src/agent-launcher";
import { buildKernelCredentialLaunch } from "../../packages/gateway/src/kernel-credentials";
import { resolveClaudeNativeExecutable } from "../../packages/gateway/src/ai-providers/claude-native-executable";
import { createGenericHarnessModelCatalogReader } from "../../packages/gateway/src/ai-providers/generic-harness-model-catalog";
import { createGatewayClaudeChatRuntime } from "../../packages/gateway/src/chat/claude-native-chat-runtime";
import { createCanonicalCodingChatProviderAdapter } from "../../packages/gateway/src/chat/coding-provider-adapter";
import { createPiCodingAgentProvider } from "../../packages/gateway/src/coding-agents/pi-provider";
import { createCodingAgentThreadStore } from "../../packages/gateway/src/coding-agents/thread-store";

// QA receipt #24e follow-up (ENG-771): before qa-env enables the fake harness fixture, a preflight
// must prove that the QA Main gateway resolves `claude` and `pi` to the reviewed, installed fakes
// through the gateway's OWN resolution code (Chat launch and Provider V3 discovery), and that the
// gateway process carries no provider credential and has funded AI off. User outcome: the fixture
// never hands a synthetic credential or a QA prompt to a real harness, and never spends.
// Faults caught: a real binary earlier on PATH or in another prefix, a missing fake, a modified
// fake, credential variables or funded AI in the gateway environment, a pid that is not QA Main.

const PREFLIGHT = join(FAKE_HARNESS_SOURCE, "preflight.mts");
const TSX = resolve(__dirname, "../../node_modules/tsx/dist/loader.mjs");
type Fakes = Awaited<ReturnType<typeof installQaFakeHarness>>;
let fakes: Fakes | undefined;
let gateway: ChildProcess | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  gateway?.kill("SIGKILL");
  gateway = undefined;
  await fakes?.close();
  fakes = undefined;
});

/** A stand-in for the QA Main gateway process: only its environment matters to the preflight. */
async function standInGateway(env: Record<string, string>): Promise<number> {
  gateway = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { env, stdio: "ignore" });
  await vi.waitFor(() => expect(existsSync(`/proc/${gateway!.pid}/environ`)).toBe(true));
  return gateway.pid!;
}

function qaGatewayEnv(f: Fakes, extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: `${join(f.root, "gateway-path")}:/usr/bin:/bin`, HOME: "/home/hamed", MATRIX_HOME: f.home,
    MATRIX_NODE_PREFIX: f.prefix, MATRIX_HANDLE: "studio-qa", MATRIX_RUNTIME_SLOT: "primary",
    MATRIX_FUNDED_AI_ENABLED: "false", MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "false",
    MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS: "claude,codex,pi", ...extra,
  };
}

async function realStub(directory: string, name: string, marker?: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  const path = join(directory, name);
  await writeFile(path, ["#!/bin/sh", marker ? `env | cut -d= -f1 > ${JSON.stringify(marker)}; echo "HOME=$HOME" >> ${JSON.stringify(marker)}` : "",
    `echo "0.0.9 (Claude Code)"`, "exit 1", ""].join("\n"), { mode: 0o755 });
  return path;
}

function preflight(pid: number, source: "codex" | "claude" = "codex", extra: string[] = []) {
  const result = spawnSync(process.execPath, ["--conditions=development", "--import", TSX, PREFLIGHT, "--gateway-pid", String(pid), "--source", source, ...extra],
    { encoding: "utf8", timeout: 60_000, cwd: resolve(__dirname, "../..") });
  let report: { ok: boolean; checks: Array<{ id: string; ok: boolean; reason?: string; resolved?: string; names?: string[]; note?: string }> } | null = null;
  try {
    report = JSON.parse(result.stdout);
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, report };
}

const failed = (report: ReturnType<typeof preflight>["report"]) => report?.checks.filter((check) => !check.ok).map((check) => check.id) ?? [];
const admission = (result: ReturnType<typeof preflight>) => result.report!.checks.find((check) => check.id === "codex.admission_ready");
const accountProven = (result: ReturnType<typeof preflight>) => result.report!.checks.find((check) => check.id === "codex.account_proven");

/** The synthetic ChatGPT principal the fake reports, observed through the gateway's native account reader. */
async function fakeCodexPrincipal(f: Fakes): Promise<string> {
  const metadata = await createCodexNativeAccountMetadataReader({ executable: f.bin("codex"), cwd: f.home,
    environment: codexNativeEnvironment(f.home, { PATH: process.env.PATH ?? "", MATRIX_NODE_PREFIX: f.prefix }) })({ includeUsage: false });
  const generation = metadata ? nativeAccountPrincipalFingerprint(metadata) : null;
  if (!generation) throw new Error("The fake Codex account was not observed");
  return generation;
}

/**
 * Saved Codex consent, as Settings saves it after a verified login: login completion accepts only a route model that
 * the owner OpenAI profile offers, which is `provider-default` ("Selected in Codex").
 */
async function writeCodexConsent(f: Fakes, generation: string): Promise<void> {
  await mkdir(join(f.home, "system", "ai-providers"), { recursive: true });
  await writeFile(join(f.home, "system", "ai-providers", "settings.json"), JSON.stringify({ schemaVersion: 1, revision: 3,
    harnesses: [{ id: "codex", driverId: "codex", harness: "codex", displayName: "Codex", accentColor: null, enabled: true,
      selectedAccountId: "owner_codex", accessSourceId: "owner_openai_profile", nativeAccountGeneration: generation, nativeAccountConsentRevision: 1,
      route: { kind: "fixed", providerId: "openai", modelId: "provider-default" } }],
    accountProfiles: [], gatewayPolicy: null, receipts: [] }));
}

/** Every entry under the home with its type, mode, mtime and content: any write, create or delete changes it. */
async function homeDigest(home: string): Promise<string> {
  const hash = createHash("sha256");
  for (const name of (await readdir(home, { recursive: true })).sort()) {
    const path = join(home, name);
    const info = await lstat(path);
    hash.update(`${name}\0${info.mode}\0${info.isFile() ? `${info.mtimeMs}\0${info.size}` : ""}\0`);
    if (info.isFile()) hash.update(await readFile(path));
    else if (info.isSymbolicLink()) hash.update(await readlink(path));
  }
  return hash.digest("hex");
}

describe("preflight: the QA Main gateway resolves exactly the reviewed fakes", () => {
  it("passes for the Codex source when Chat, native admission and Settings resolve the fakes and the environment is clean", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    const result = preflight(await standInGateway(qaGatewayEnv(fakes, { MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS: "codex,pi" })));
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.report!.checks.map((check) => check.id)).toEqual(expect.arrayContaining([
      "gateway.identity", "gateway.credentials", "gateway.funded_ai", "install.hashes", "install.reviewed_source",
      "gateway.workspace_providers", "resolve.chat.codex", "resolve.settings.codex", "gateway.codex_control_socket",
      "codex.admission_ready", "codex.account_proven", "resolve.chat.pi", "resolve.settings.pi"]));
    expect(result.report!.checks.find((check) => check.id === "resolve.chat.codex")!.resolved).toBe(join(fakes.prefix, "bin", "codex"));
  }, 90_000);

  it("passes for the Claude fallback source", async () => {
    fakes = await installQaFakeHarness(["claude", "pi"]);
    const result = preflight(await standInGateway(qaGatewayEnv(fakes)), "claude");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.report!.checks.find((check) => check.id === "resolve.chat.claude")!.resolved).toBe(join(fakes.prefix, "bin", "claude"));
  }, 90_000);

  it("fails closed when a real claude comes earlier on the Chat launch PATH", async () => {
    fakes = await installQaFakeHarness();
    const stub = await realStub(join(fakes.home, ".local", "bin"), "claude");
    const result = preflight(await standInGateway(qaGatewayEnv(fakes)), "claude");
    expect(result.status).toBe(1);
    expect(failed(result.report)).toEqual(["resolve.chat.claude"]);
    expect(result.report!.checks.find((check) => check.id === "resolve.chat.claude")!.resolved).toBe(stub);
  }, 90_000);

  it.each(["codex", "claude"] as const)("fails closed (%s source) when the gateway's prefix is another prefix holding real binaries", async (source) => {
    fakes = await installQaFakeHarness();
    const other = join(fakes.root, "devnode");
    for (const name of ["claude", "codex", "pi"]) await realStub(join(other, "bin"), name);
    const result = preflight(await standInGateway(qaGatewayEnv(fakes, { MATRIX_NODE_PREFIX: other })), source);
    expect(result.status).toBe(1);
    expect(failed(result.report)).toEqual(expect.arrayContaining(["gateway.identity", `resolve.chat.${source}`,
      `resolve.settings.${source}`, "resolve.chat.pi", "resolve.settings.pi"]));
  }, 90_000);

  it.each(["codex", "claude"] as const)("fails closed (%s) when the fake is missing and a real one sits later on the gateway PATH", async (source) => {
    fakes = await installQaFakeHarness();
    await rm(join(fakes.prefix, "bin", source));
    const stub = await realStub(join(fakes.root, "gateway-path"), source);
    const result = preflight(await standInGateway(qaGatewayEnv(fakes)), source);
    expect(result.status).toBe(1);
    expect(failed(result.report)).toEqual(expect.arrayContaining(["install.hashes", `resolve.chat.${source}`, `resolve.settings.${source}`]));
    expect(result.report!.checks.find((check) => check.id === `resolve.settings.${source}`)!.resolved).toBe(stub);
    // Chat pins Codex to the prefix path (no PATH fallback); Claude's Chat launch walks PATH.
    expect(result.report!.checks.find((check) => check.id === `resolve.chat.${source}`)).toMatchObject(source === "codex"
      ? { resolved: join(fakes.prefix, "bin", "codex"), reason: "resolves_to_a_missing_binary" } : { resolved: stub });
  }, 90_000);

  // Since d30c09fc87 a long home's socket moves to a short owner-private runtime dir, so QA Main's 47-byte home passes.
  async function longHomeGateway(tmpRoot: string): Promise<number> {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    // As long as /home/hamed/projects/studio-v2-swarm/devhome-qa (47 bytes): the default socket would need 131.
    const longHome = join(fakes.root, "q".repeat(47 - fakes.root.length - 1));
    await writeQaHandle(longHome);
    expect(runInstaller(["install", "--prefix", fakes.prefix, "--home", `${longHome}=primary`]).status).toBe(0);
    await mkdir(tmpRoot, { recursive: true });
    return standInGateway(qaGatewayEnv(fakes, { MATRIX_HOME: longHome, TMPDIR: tmpRoot }));
  }
  const socketCheck = (result: ReturnType<typeof preflight>) => result.report!.checks.find((check) => check.id === "gateway.codex_control_socket")!;

  it("passes a QA-length home whose runtime dir the first Codex launch will create", async () => {
    const tmpRoot = join(tmpdir(), `qa-socket-${process.pid}-missing`);
    const result = preflight(await longHomeGateway(tmpRoot));
    expect(socketCheck(result).ok).toBe(true);
    expect(socketCheck(result).note).toBe("runtime_dir_created_0700_at_first_codex_launch");
    expect(Buffer.byteLength(socketCheck(result).resolved!)).toBeLessThanOrEqual(107);
    expect(existsSync(join(tmpRoot, `matrix-codex-${process.getuid!()}`))).toBe(false);
  }, 90_000);

  it("passes a QA-length home with an existing owner-private runtime dir", async () => {
    const tmpRoot = join(tmpdir(), `qa-socket-${process.pid}-private`);
    await mkdir(join(tmpRoot, `matrix-codex-${process.getuid!()}`), { recursive: true, mode: 0o700 });
    await chmod(join(tmpRoot, `matrix-codex-${process.getuid!()}`), 0o700);
    const result = preflight(await longHomeGateway(tmpRoot));
    expect(socketCheck(result).ok).toBe(true);
    expect(socketCheck(result).resolved!.startsWith(join(tmpRoot, `matrix-codex-${process.getuid!()}`))).toBe(true);
  }, 90_000);

  it("fails closed when the runtime dir exists but is not owner-private 0700", async () => {
    const tmpRoot = join(tmpdir(), `qa-socket-${process.pid}-loose`);
    await mkdir(join(tmpRoot, `matrix-codex-${process.getuid!()}`), { recursive: true });
    await chmod(join(tmpRoot, `matrix-codex-${process.getuid!()}`), 0o755);
    const result = preflight(await longHomeGateway(tmpRoot));
    expect(result.status).toBe(1);
    expect(socketCheck(result)).toMatchObject({ ok: false, reason: "runtime_dir_not_owner_private_0700" });
  }, 90_000);

  it("fails closed when the gateway does not compose the source or Pi workspace provider", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    const result = preflight(await standInGateway(qaGatewayEnv(fakes, { MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS: "codex" })));
    expect(result.status).toBe(1);
    expect(failed(result.report)).toEqual(["gateway.workspace_providers"]);
    expect(result.report!.checks.find((check) => check.id === "gateway.workspace_providers")!.names).toEqual(["pi"]);
  }, 90_000);

  // qa-env: the V3 Claude usage reader calls api.anthropic.com when the runtime home holds a Claude OAuth credential
  // file, so the fixture window must have none. Existence only; the file content is never read or printed.
  it("fails closed when the runtime home holds a Claude credentials file, and passes without one", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    const clean = preflight(await standInGateway(qaGatewayEnv(fakes)));
    expect(clean.report!.checks.find((check) => check.id === "gateway.claude_oauth_credentials_absent")!.ok).toBe(true);
    gateway?.kill();
    await mkdir(join(fakes.home, ".claude"), { recursive: true });
    await writeFile(join(fakes.home, ".claude", ".credentials.json"), "{\"claudeAiOauth\":{\"accessToken\":\"never-printed\"}}");
    const dirty = preflight(await standInGateway(qaGatewayEnv(fakes)));
    expect(dirty.status).toBe(1);
    expect(dirty.report!.checks.find((check) => check.id === "gateway.claude_oauth_credentials_absent"))
      .toMatchObject({ ok: false, reason: "claude_credentials_file_present" });
    expect(JSON.stringify(dirty.report)).not.toContain("never-printed");
  }, 90_000);

  it("fails closed when an installed fake was modified", async () => {
    fakes = await installQaFakeHarness();
    await appendFile(join(fakes.prefix, "lib", "matrix-qa-fake-harness", "pi.mjs"), "\n// changed\n");
    const result = preflight(await standInGateway(qaGatewayEnv(fakes)));
    expect(result.status).toBe(1);
    expect(failed(result.report)).toEqual(expect.arrayContaining(["install.hashes", "install.reviewed_source"]));
  }, 90_000);

  it("fails closed on credential variables or funded AI in the gateway environment, naming variables only", async () => {
    fakes = await installQaFakeHarness();
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    const secret = "sk-ant-api03-must-never-be-printed";
    const result = preflight(await standInGateway(qaGatewayEnv(fakes, {
      ANTHROPIC_API_KEY: secret, CLAUDE_CODE_OAUTH_TOKEN: "oauth-secret", CODEX_HOME: "/codex-home", OPENAI_API_KEY: "",
      OPENAI_BASE_URL: "https://example.invalid", CHATGPT_ACCESS_TOKEN: "chatgpt-secret", MATRIX_CODEX_TURN_DEADLINE_MS: "60000",
      MATRIX_FUNDED_AI_ENABLED: "true",
    })));
    expect(result.status).toBe(1);
    // A CODEX_HOME outside the runtime home is refused by the gateway's native Codex profile, so admission cannot read the account.
    expect(failed(result.report)).toEqual(["gateway.credentials", "gateway.funded_ai", "codex.admission_ready", "codex.account_proven"]);
    expect(admission(result)).toMatchObject({ ok: false, reason: "native_account_unavailable" });
    expect(accountProven(result)).toMatchObject({ ok: false, reason: "account_unproven" });
    expect(result.report!.checks.find((check) => check.id === "gateway.credentials")!.names!.sort())
      .toEqual(["ANTHROPIC_API_KEY", "CHATGPT_ACCESS_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_HOME", "OPENAI_API_KEY", "OPENAI_BASE_URL"]);
    expect(result.stdout + result.stderr).not.toContain("chatgpt-secret");
    expect(result.stdout + result.stderr).not.toContain(secret);
    expect(result.stdout + result.stderr).not.toContain("oauth-secret");
  }, 90_000);

  it("fails closed for a process that is not the QA Main gateway", async () => {
    fakes = await installQaFakeHarness();
    const result = preflight(await standInGateway(qaGatewayEnv(fakes, { MATRIX_HANDLE: "studio-dev", MATRIX_RUNTIME_SLOT: "owned-9a7e0001" })));
    expect(result.status).toBe(1);
    expect(failed(result.report)).toContain("gateway.identity");
  }, 90_000);
});

// #24e: the Settings page can show "Status out of date" from a cached projection while Chat admission would
// still admit (or the reverse). codex.admission_ready runs the gateway's own Codex Chat admission
// (createNativeCodexRuntime -> createCodexExecutionAdmission, the real app-server account reader against the
// installed fake, the saved consent row) without starting a session or writing anything.
// User outcome: the fixture pools are installed only when a Codex Chat send would be admitted on QA Main.
// Faults caught: missing or foreign consent, an open revocation, a missing fake, and a preflight that writes.
describe("preflight: codex.admission_ready runs the gateway's real Codex Chat admission, read-only", () => {
  const codexGateway = (f: Fakes) => standInGateway(qaGatewayEnv(f, { MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS: "codex,pi" }));

  it("admits when the saved consent is the fake's synthetic principal, prints no account detail and changes no file", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    const generation = await fakeCodexPrincipal(fakes);
    await writeCodexConsent(fakes, generation);
    const before = await homeDigest(fakes.home);
    const result = preflight(await codexGateway(fakes));
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(admission(result)).toEqual({ id: "codex.admission_ready", ok: true });
    expect(await homeDigest(fakes.home)).toBe(before);
    for (const detail of [generation, "qa-codex-limit@studio-qa.invalid", "qa-codex-subscription"]) {
      expect(result.stdout + result.stderr).not.toContain(detail);
    }
  }, 90_000);

  it("fails no_consent_row when no Codex row is saved", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    const before = await homeDigest(fakes.home);
    const result = preflight(await codexGateway(fakes));
    expect(result.status).toBe(1);
    expect(failed(result.report)).toEqual(["codex.admission_ready", "codex.account_proven"]);
    expect(admission(result)).toMatchObject({ ok: false, reason: "no_consent_row" });
    expect(accountProven(result)).toMatchObject({ ok: false, reason: "consent_not_ready" });
    expect(await homeDigest(fakes.home)).toBe(before);
  }, 90_000);

  it("fails principal_mismatch when the saved consent names another account", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, createHash("sha256").update("another ChatGPT account").digest("hex"));
    const before = await homeDigest(fakes.home);
    const result = preflight(await codexGateway(fakes));
    expect(result.status).toBe(1);
    expect(admission(result)).toMatchObject({ ok: false, reason: "principal_mismatch" });
    expect(await homeDigest(fakes.home)).toBe(before);
  }, 90_000);

  it("fails revoked while a Codex revocation is open", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    await writeFile(join(fakes.home, "system", "ai-providers", "codex-execution-revocation.json"), JSON.stringify({ version: 1, state: "draining" }));
    const before = await homeDigest(fakes.home);
    const result = preflight(await codexGateway(fakes));
    expect(result.status).toBe(1);
    expect(admission(result)).toMatchObject({ ok: false, reason: "revoked" });
    expect(await homeDigest(fakes.home)).toBe(before);
  }, 90_000);

  it("fails closed, running no other codex, when the fake is missing", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    await rm(join(fakes.prefix, "bin", "codex"));
    const marker = join(fakes.root, "real-codex-ran");
    await realStub(join(fakes.root, "gateway-path"), "codex", marker);
    const result = preflight(await codexGateway(fakes));
    expect(result.status).toBe(1);
    expect(admission(result)).toMatchObject({ ok: false, reason: "native_account_unavailable" });
    expect(existsSync(marker)).toBe(false);
  }, 90_000);

  // The admission's session registry stops and drops expired session references before it answers, and
  // records a revocation if it cannot. The preflight must never do either on QA Main, so it refuses instead.
  it("refuses without running admission while an expired Codex session reference is pending, writing nothing", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    await writeFile(join(fakes.home, "system", "ai-providers", "codex-execution-sessions.json"),
      JSON.stringify([{ sessionId: "sess_qa_expired", userId: "default", binding: null, expiresAt: Date.now() - 1000 }]));
    const before = await homeDigest(fakes.home);
    const result = preflight(await codexGateway(fakes));
    expect(result.status).toBe(1);
    expect(admission(result)).toMatchObject({ ok: false, reason: "unavailable" });
    expect(await homeDigest(fakes.home)).toBe(before);
    expect(existsSync(join(fakes.home, "system", "ai-providers", "codex-execution-revocation.json"))).toBe(false);
  }, 90_000);
});

// #24e: admission accepted the native Codex identity, but run admission recorded no account, so the usage
// limit named no pool member and no automatic switch could be planned. codex.account_proven runs the gateway's
// own run account proof (createChatRunAccountProof + proveRunAccount) over a real Provider Settings store whose
// native identity reader is the same native Codex runtime admission uses.
// User outcome: the #24e window opens only when a Codex run on QA Main would record owner_codex, the account the
// pool switch acts on. Faults caught: an unproven run account, consent not yet written (told apart from a real
// failure), a missing pool member once pools are installed, and a preflight that writes.
describe("preflight: codex.account_proven runs the gateway's real run account proof, read-only", () => {
  const codexGateway = (f: Fakes, extra: Record<string, string> = {}) =>
    standInGateway(qaGatewayEnv(f, { MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS: "codex,pi", ...extra }));

  it("proves owner_codex as a personal subscription, prints no account detail and changes no file", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    const generation = await fakeCodexPrincipal(fakes);
    await writeCodexConsent(fakes, generation);
    const before = await homeDigest(fakes.home);
    const result = preflight(await codexGateway(fakes));
    expect(result.status, result.stdout + result.stderr).toBe(0);
    // No owner database: pools are not installed yet, so the member lookup is skipped and says so.
    expect(accountProven(result)).toEqual({ id: "codex.account_proven", ok: true, note: "pool_member_not_checked_no_owner_database" });
    expect(await homeDigest(fakes.home)).toBe(before);
    for (const detail of [generation, "owner_codex", "qa-codex-limit@studio-qa.invalid", "qa-codex-subscription"]) {
      expect(result.stdout + result.stderr).not.toContain(detail);
    }
  }, 90_000);

  it("fails account_unproven, not consent_not_ready, when the saved consent names another account", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, createHash("sha256").update("another ChatGPT account").digest("hex"));
    const before = await homeDigest(fakes.home);
    const result = preflight(await codexGateway(fakes));
    expect(result.status).toBe(1);
    expect(accountProven(result)).toMatchObject({ ok: false, reason: "account_unproven" });
    expect(await homeDigest(fakes.home)).toBe(before);
  }, 90_000);

  it("does not run on anything but the verified fake", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    await rm(join(fakes.prefix, "bin", "codex"));
    const marker = join(fakes.root, "real-codex-ran");
    await realStub(join(fakes.root, "gateway-path"), "codex", marker);
    const result = preflight(await codexGateway(fakes));
    expect(accountProven(result)).toMatchObject({ ok: false, reason: "account_unproven", note: "not_run_codex_is_not_the_verified_fake" });
    expect(existsSync(marker)).toBe(false);
  }, 90_000);

  it("with --require-pool, fails no_pool_member when the pool cannot be read", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    const result = preflight(await codexGateway(fakes), "codex", ["--require-pool"]);
    expect(result.status).toBe(1);
    expect(accountProven(result)).toMatchObject({ ok: false, reason: "no_pool_member", note: "no_owner_database" });
  }, 90_000);

  it("never reads the pool from a non-local database (no network)", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    const result = preflight(await codexGateway(fakes, { DATABASE_URL: "postgresql://user:db-secret@db.example.invalid:5432/owner" }),
      "codex", ["--require-pool"]);
    expect(accountProven(result)).toMatchObject({ ok: false, reason: "no_pool_member", note: "owner_database_not_local" });
    expect(result.stdout + result.stderr).not.toContain("db-secret");
  }, 90_000);
});

// The owner database half needs a real PostgreSQL server the preflight child can reach (PGlite has no socket):
// disposable loopback PostgreSQL via MATRIX_TEST_POSTGRES_URL, the same rule as the joint switch suite.
const nativeUrl = process.env.MATRIX_TEST_POSTGRES_URL;
describe.skipIf(!nativeUrl)("preflight: codex.account_proven reads the owner's pool read-only (native PostgreSQL)", () => {
  let database: string | undefined;
  let admin: import("pg").Pool | undefined;
  afterEach(async () => {
    if (admin && database) await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin?.end();
    admin = undefined;
    database = undefined;
  });

  async function ownerDatabase(seed?: (db: import("kysely").Kysely<any>) => Promise<void>): Promise<string> {
    const address = new URL(nativeUrl!);
    if (!["127.0.0.1", "localhost"].includes(address.hostname) || !address.pathname.includes("test")) {
      throw new Error("Disposable loopback PostgreSQL is required");
    }
    const pg = (await import("pg")).default;
    admin = new pg.Pool({ connectionString: nativeUrl, max: 1 });
    database = `qa_pool_${createHash("sha256").update(String(Math.random())).digest("hex").slice(0, 16)}`;
    await admin.query(`CREATE DATABASE "${database}"`);
    const url = new URL(nativeUrl!);
    url.pathname = `/${database}`;
    if (seed) {
      const { Kysely, PostgresDialect } = await import("kysely");
      const db = new Kysely<any>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url.toString(), max: 2 }) }) });
      try { await seed(db); } finally { await db.destroy(); }
    }
    return url.toString();
  }

  const seedPool = (members: Array<{ accountRef: string; kind: "personal_subscription" | "api_key" }>) => async (db: import("kysely").Kysely<any>) => {
    const { AccountPoolRepository } = await import("../../packages/gateway/src/ai-accounts/repository");
    const pool = new AccountPoolRepository(db);
    await pool.bootstrap();
    await pool.update({ harness: "codex", onLimit: "handoff", autoContinue: false, baseRevision: 0, midTaskAutoSwitch: true,
      askBeforePayAsYouGo: false, members: members.map((member) => ({ ...member, label: "QA", provider: "openai", enabled: true })) });
  };

  it("requires the seeded owner_codex member, and finds it", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    const url = await ownerDatabase(seedPool([{ accountRef: "owner_codex", kind: "personal_subscription" }]));
    const result = preflight(await standInGateway(qaGatewayEnv(fakes, { MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS: "codex,pi", DATABASE_URL: url })),
      "codex", ["--require-pool"]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(accountProven(result)).toEqual({ id: "codex.account_proven", ok: true, note: "pool_member_found" });
  }, 90_000);

  it("fails no_pool_member when the codex pool has no owner_codex member", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    const url = await ownerDatabase(seedPool([{ accountRef: "owner_openai", kind: "api_key" }]));
    const result = preflight(await standInGateway(qaGatewayEnv(fakes, { MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS: "codex,pi", DATABASE_URL: url })));
    expect(result.status).toBe(1);
    expect(accountProven(result)).toMatchObject({ ok: false, reason: "no_pool_member" });
  }, 90_000);

  it("skips with a note before pools are installed, creating no table", async () => {
    fakes = await installQaFakeHarness(["codex", "pi"]);
    await writeCodexConsent(fakes, await fakeCodexPrincipal(fakes));
    const url = await ownerDatabase();
    const env = qaGatewayEnv(fakes, { MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS: "codex,pi", DATABASE_URL: url });
    const skipped = preflight(await standInGateway(env));
    expect(skipped.status, skipped.stdout + skipped.stderr).toBe(0);
    expect(accountProven(skipped)).toEqual({ id: "codex.account_proven", ok: true, note: "pools_not_installed" });
    gateway?.kill("SIGKILL");
    const required = preflight(await standInGateway(env), "codex", ["--require-pool"]);
    expect(accountProven(required)).toMatchObject({ ok: false, reason: "no_pool_member", note: "pools_not_installed" });
    const pg = (await import("pg")).default;
    const owner = new pg.Pool({ connectionString: url, max: 1 });
    try {
      expect((await owner.query("SELECT to_regclass('ai_account_pool_policy') AS policy")).rows[0].policy).toBeNull();
    } finally { await owner.end(); }
  }, 90_000);
});

// Without the preflight, what the gateway does today when a fake is missing. Production
// composition: server.ts gives the Pi provider no command/env, and Claude launches by name.
describe("with a fake removed, the gateway's own fallback behaviour", () => {
  it("Pi refuses: the prefix path is absolute, so no other pi on PATH ever runs", async () => {
    fakes = await installQaFakeHarness();
    await rm(join(fakes.prefix, "bin", "pi"));
    const marker = join(fakes.root, "real-pi-ran");
    await realStub(join(fakes.root, "gateway-path"), "pi", marker);
    vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
    vi.stubEnv("PATH", `${join(fakes.root, "gateway-path")}:${process.env.PATH}`);
    const provider = createPiCodingAgentProvider({ homePath: fakes.home,
      resolveProjectPath: async () => fakes!.project,
      resolveCredentialLaunch: async () => ({ env: { ANTHROPIC_API_KEY: "sk-ant-qa-synthetic-never-sent" } }) });
    expect(await provider.getSummary({ now: () => new Date() } as never)).toMatchObject({ installStatus: "missing", availability: "unavailable" });
    const settings = await createGenericHarnessModelCatalogReader({ homePath: fakes.home, enabledHarnesses: ["pi"] }).getCatalog();
    expect(settings.failures).toEqual(["pi"]);
    const threads = createCodingAgentThreadStore({ homePath: fakes.home, providers: [provider] });
    const root = { ref: { kind: "project" as const, projectId: "project_qa" }, fingerprint: "f".repeat(64),
      primaryWorkspaceRoot: fakes.project, projectSlug: "project_qa" };
    const world = await createChatSwitchWorld({ settings: accountSettings({ pi: "owner_anthropic_key" }),
      catalog: switchCatalog([{ id: "pi_default", driverKind: "pi" }]), drivers: [],
      realAdapters: [createCanonicalCodingChatProviderAdapter({ providerId: "pi", threads, homePath: fakes.home })],
      orchestrator: { executionRoots: { resolve: async () => root, revalidate: async () => root } } });
    try {
      await world.repository.create(world.owner, { id: "chat_pi_missing", clientRequestId: "req_pi_missing", title: "Missing" });
      const admitted = await world.orchestrator.admitTurn(world.principal, world.owner, "chat_pi_missing", {
        clientRequestId: "req_pi_missing_turn", baseRevision: 0, parts: [{ type: "text", text: "Anything." }],
        selection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" }, interactionMode: "default",
        permissionMode: "supervised", executionRoot: root.ref });
      await vi.waitFor(async () => expect((await world.runRow(admitted.run.id)).status).toBe("failed"), { timeout: 20_000 });
      await world.settle();
    } finally {
      await world.close();
    }
    expect(existsSync(marker)).toBe(false);
  }, 60_000);

  it("FINDING (not patched): Claude falls back to the next claude on the gateway PATH, for Chat and for Settings", async () => {
    fakes = await installQaFakeHarness();
    await rm(join(fakes.prefix, "bin", "claude"));
    const marker = join(fakes.root, "real-claude-ran");
    const stub = await realStub(join(fakes.root, "gateway-path"), "claude", marker);
    await writeFile(join(fakes.home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "qa-synthetic-account" } }));
    vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
    vi.stubEnv("PATH", `${join(fakes.root, "gateway-path")}:${process.env.PATH}`);
    // Provider V3 native metadata (`claude auth status`) resolves the same fallback.
    expect(resolveClaudeNativeExecutable(fakes.home)).toBe(stub);
    const claude = createGatewayClaudeChatRuntime({ homePath: fakes.home, resolveCredentialLaunch: async () =>
      buildKernelCredentialLaunch(fakes!.home, buildAgentRuntimeEnvironment(fakes!.home), "owner_claude_profile", undefined, { requestClass: "interactive" }) });
    const root = { ref: { kind: "project" as const, projectId: "project_qa" }, fingerprint: "f".repeat(64),
      primaryWorkspaceRoot: fakes.project, projectSlug: "project_qa" };
    const world = await createChatSwitchWorld({ settings: accountSettings({ claude: "owner_claude_profile" }),
      catalog: switchCatalog([{ id: "claude_code_default", driverKind: "claude_code" }]), drivers: [], realAdapters: [claude.adapter],
      orchestrator: { executionRoots: { resolve: async () => root, revalidate: async () => root } } });
    try {
      await world.repository.create(world.owner, { id: "chat_claude_missing", clientRequestId: "req_claude_missing", title: "Missing" });
      const admitted = await world.orchestrator.admitTurn(world.principal, world.owner, "chat_claude_missing", {
        clientRequestId: "req_claude_missing_turn", baseRevision: 0, parts: [{ type: "text", text: "Anything." }],
        selection: { instanceId: "claude_code_default", model: "claude-sonnet-5" }, interactionMode: "default",
        permissionMode: "supervised", executionRoot: root.ref });
      await vi.waitFor(async () => expect((await world.runRow(admitted.run.id)).status).toBe("failed"), { timeout: 20_000 });
      await world.settle();
    } finally {
      await world.close();
    }
    // The other binary ran with the QA home (its synthetic .claude.json); no API key on this route.
    const seen = await readFile(marker, "utf8");
    expect(seen).toContain(`HOME=${fakes.home}`);
    expect(seen.split("\n")).not.toContain("ANTHROPIC_API_KEY");
  }, 60_000);

  it("Codex Chat, native admission, the event bridge, the model catalog and detection refuse: their path is the absolute prefix binary", async () => {
    fakes = await installQaFakeHarness(["codex"]);
    await rm(join(fakes.prefix, "bin", "codex"));
    const marker = join(fakes.root, "real-codex-ran");
    await realStub(join(fakes.root, "gateway-path"), "codex", marker);
    vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
    vi.stubEnv("MATRIX_HOME", fakes.home);
    vi.stubEnv("PATH", `${join(fakes.root, "gateway-path")}:${process.env.PATH}`);
    // server.ts: one executable for the launcher, native admission, the event bridge and the catalog.
    const executable = resolveWorkspaceProviderRuntime({ ...process.env, MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS: "codex,pi" }).codexExecutable!;
    expect(executable).toBe(join(fakes.prefix, "bin", "codex"));
    expect(await createCodexEventBridge({ homePath: fakes.home, codexExecutable: executable }).healthCheck()).toEqual({ ok: false });
    expect(await createCodexNativeAccountMetadataReader({ executable, cwd: fakes.home,
      environment: codexNativeEnvironment(fakes.home, { PATH: process.env.PATH ?? "", MATRIX_NODE_PREFIX: fakes.prefix }) })({ includeUsage: false })).toBeNull();
    await expect(createCodexModelCatalogSource({ executable, cwd: fakes.home, maxAttempts: 1 })(
      { id: "codex", kind: "codex", availability: "available", authStatus: "unknown", installStatus: "installed" } as never)).rejects.toThrow();
    const detected = await createAgentLauncher({ runtimeHome: fakes.home, cwd: fakes.home, codexExecutable: executable }).detectAgentCredentials();
    expect(detected.agents.find((agent) => agent.id === "codex")).toMatchObject({ installState: "missing" });
    expect(existsSync(marker)).toBe(false);
  }, 60_000);

  it("FINDING (not patched): the Settings Codex connection and account lifecycle fall back to the next codex on the gateway PATH", async () => {
    fakes = await installQaFakeHarness(["codex"]);
    await rm(join(fakes.prefix, "bin", "codex"));
    const stub = await realStub(join(fakes.root, "gateway-path"), "codex");
    vi.stubEnv("MATRIX_NODE_PREFIX", fakes.prefix);
    vi.stubEnv("PATH", `${join(fakes.root, "gateway-path")}:${process.env.PATH}`);
    // codex-settings-connection.ts and provider-cli-account-lifecycle.ts (login status, logout, metadata).
    expect(resolveCodexNativeExecutable(fakes.home)).toBe(stub);
  });
});
