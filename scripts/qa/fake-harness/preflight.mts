// QA-only preflight for the fake Chat harness fixture (ENG-771, Figma 5.5 receipt #24e).
// qa-env runs it against the QA Main gateway BEFORE enabling the fixture; a non-zero exit means
// do not enable it. Run from a checkout with node_modules:
//
//   node --conditions=development --import tsx scripts/qa/fake-harness/preflight.mts --gateway-pid <pid> [--source codex|claude]
//
// The source is `codex` for #24e (orchestrator option b); `claude` checks the documented fallback.
// It reads the gateway's environment from /proc/<pid>/environ (variable NAMES are reported, values
// never), then resolves the source and `pi` with the gateway's OWN resolution code under that
// environment, never a reimplementation:
//   resolve.chat.codex      resolveWorkspaceProviderRuntime(gateway env).codexExecutable: the one path
//                           server.ts hands to the agent launcher (Chat runner), native admission and
//                           the V3 account reader, the event bridge, the model catalog and detection.
//   resolve.settings.codex  resolveCodexNativeExecutable, as the Settings Codex connection and the
//                           account lifecycle (login status, logout, account metadata) resolve it.
//   gateway.codex_control_socket  the runner's control socket for this home fits the 108-byte
//                           Unix socket path limit (codexProviderControlPath).
//   codex.admission_ready   the gateway's own Codex Chat admission (createNativeCodexRuntime ->
//                           createCodexExecutionAdmission, its app-server account reader on the verified
//                           fake, the saved consent row) admits the runtime owner now. Read-only: no
//                           session is started, registered or stopped and no file is written; it is
//                           independent of the Settings page's cached account status.
//   codex.account_proven    the gateway's run account proof (createChatRunAccountProof + proveRunAccount over a
//                           real ProviderSettingsStore fed by the same native Codex runtime) records owner_codex,
//                           a personal subscription, for a Codex run now; with a loopback owner database, the
//                           codex pool has that member (findPoolMember). consent_not_ready before Settings saves
//                           the login's consent; --require-pool turns "pools not installed" into no_pool_member.
//   resolve.chat.claude     buildClaudeChatLaunch + claudeChatLaunchEnvironment + resolveClaudeNativeProtocol
//                           (the absolute command Chat probes and launches; the same PATH lookup as
//                           agent-launcher detection and the SDK model inventory, which spawn `claude`
//                           with buildAgentRuntimeEnvironment's PATH). Nothing is executed: the probe's
//                           spawn is replaced, only the resolved command is kept.
//   resolve.settings.claude resolveClaudeNativeExecutable (Provider V3 `claude auth status` metadata).
//   resolve.chat.pi         resolvePiCommand as the production Pi provider calls it (no command/env).
//   resolve.settings.pi     resolvePiCommand with buildPiChildEnvironment, as the Settings and Chat
//                           Pi model catalogs call it.
// Each must be the installed fake, whose files must match the installer's recorded sha256 and the
// reviewed source in this checkout. The gateway environment must name the QA Main runtime, enable
// the source and Pi workspace providers, carry no provider credential variable (Anthropic, Claude,
// OPENAI_*, CODEX_*, CHATGPT_*), and have funded AI and its control plane off.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const QA_HANDLE = "studio-qa";
const INSTALL_DIRECTORY = "matrix-qa-fake-harness";
type Source = "codex" | "claude";
const RUNTIME_FILES = ["qa-guard.mjs", "qa-receipt.mjs", "claude.mjs", "codex.mjs", "pi.mjs"];
const CREDENTIAL_NAME = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|OPENAI_[A-Z0-9_]*|CODEX_[A-Z0-9_]*|CHATGPT_[A-Z0-9_]*)$/;
const UNIX_SOCKET_PATH_MAX_BYTES = 107;
const FUNDED_OFF = ["MATRIX_FUNDED_AI_ENABLED", "MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED"];
const SOURCE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const GATEWAY_SOURCE = join(SOURCE_DIRECTORY, "../../../packages/gateway/src");

interface Check { id: string; ok: boolean; reason?: string; resolved?: string; names?: string[]; note?: string }
interface Identity { prefix: string; homes: Array<{ path: string; slot: string }>; harnesses?: string[]; sha256?: Record<string, string> }

const errorCode = (error: unknown) => error instanceof Error && "code" in error ? String(error.code) : error instanceof Error ? error.name : "unknown";
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

function realOrNull(path: string | undefined): string | null {
  if (!path) return null;
  try {
    return realpathSync(path);
  } catch (error: unknown) {
    if (["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(errorCode(error))) return null;
    throw error;
  }
}

function readGatewayEnvironment(pid: number): Map<string, string> {
  const raw = readFileSync(`/proc/${pid}/environ`);
  const env = new Map<string, string>();
  for (const entry of raw.toString("utf8").split("\0")) {
    const separator = entry.indexOf("=");
    if (separator > 0) env.set(entry.slice(0, separator), entry.slice(separator + 1));
  }
  return env;
}

function readIdentity(prefix: string | null): Identity | null {
  if (!prefix) return null;
  try {
    const value = JSON.parse(readFileSync(join(prefix, "lib", INSTALL_DIRECTORY, "qa-identity.json"), "utf8"));
    return value?.version === 1 && value.kind === INSTALL_DIRECTORY && value.handle === QA_HANDLE
      && typeof value.prefix === "string" && Array.isArray(value.homes) ? value : null;
  } catch (error: unknown) {
    if (error instanceof SyntaxError || errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

type AdmissionReason = "no_consent_row" | "principal_mismatch" | "native_proof_stale" | "native_account_unavailable" | "revoked" | "unavailable";
interface CodexRow { harness: string; accessSourceId?: string; selectedAccountId?: string; nativeAccountGeneration?: string; nativeAccountConsentRevision?: number }
interface SavedSettings { revision: number; harnesses: CodexRow[] }
// The admission runs only on the reviewed fake: a real codex app-server may refresh tokens over the network.
const ADMISSION_PREREQUISITES = ["gateway.identity", "install.hashes", "install.reviewed_source", "resolve.chat.codex"];
// Session references this close to expiry could expire during the run (see codexAdmissionReady).
const SESSION_EXPIRY_MARGIN_MS = 5 * 60_000;

/** lstat existence, as the admission's revocation gate tests it: anything but ENOENT counts as present. */
function entryPresent(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error: unknown) {
    return errorCode(error) !== "ENOENT";
  }
}

/** Why running the admission could write, or null: its session registry evicts expired references first. */
function sessionIndexHazard(path: string): string | null {
  let entries: unknown;
  try {
    entries = JSON.parse(readFileSync(path, "utf8"));
  } catch (error: unknown) {
    if (errorCode(error) === "ENOENT") return null;
    if (error instanceof SyntaxError) return "codex_session_index_unreadable";
    throw error;
  }
  if (!Array.isArray(entries)) return "codex_session_index_unreadable";
  const horizon = Date.now() + SESSION_EXPIRY_MARGIN_MS;
  return entries.every((entry) => typeof entry?.expiresAt === "number" && entry.expiresAt > horizon)
    ? null : "expired_codex_session_references_pending";
}

/**
 * The admission's getSnapshot input. In the gateway, ProviderSettingsStore projects it from the Postgres-backed
 * canonical V3 provider service, which a read-only preflight cannot construct offline, so this supplies only what the
 * admission reads for the saved Codex row: the saved revision (writable), the owner OpenAI profile source and its
 * account. That account's authState is the Settings projection of the same native proof the admission then reads and
 * verifies itself; it is the cached label #24e must not depend on. Every other gate runs unchanged: owner, revocation,
 * saved row shape and revision, a fresh verified native principal, and the consent match.
 */
function admissionSnapshot(read: () => Promise<SavedSettings | null>) {
  return async () => {
    const config = await read();
    const rows = config?.harnesses.filter((row) => row.harness === "codex") ?? [];
    const row = rows.length === 1 ? rows[0] : undefined;
    if (!config || !row?.accessSourceId || !row.selectedAccountId) throw new Error("No single saved Codex row");
    return { revision: config.revision, access: { mode: "writable" },
      accessSources: [{ id: row.accessSourceId, kind: "provider_account", providerId: "openai", accountId: row.selectedAccountId, fundingKind: "owner_account" }],
      accounts: [{ id: row.selectedAccountId, providerId: "openai", accessSourceId: row.accessSourceId, authMethod: "terminal", authState: "authenticated" }] };
  };
}

/**
 * codex.admission_ready: the gateway's Codex Chat admission, composed as server.ts composes it, answering for the
 * runtime owner. `start(owner)` without a session id is the admission check alone: it registers no session. The
 * admission throws one generic error, so a read-only diagnosis in the same order names the failure. It also finds the
 * two states in which running the admission would write, and refuses instead: expired session references (the
 * registry stops them and records a revocation when it cannot) and a legacy consent match (the admission saves the
 * upgrade alias). Account ids, emails and principals are never reported.
 */
/**
 * server.ts terminalRuntimeOwnerIds and createNativeCodexRuntime, shared by codex.admission_ready and
 * codex.account_proven so both answer through the same native Codex identity reader. The profile guard asks the
 * terminal service whether a provider login tab is running (a concurrency guard, not an admission input); the
 * session runtime is never called by either check.
 */
async function nativeCodexComposition(home: string, executable: string, env: Map<string, string>) {
  const { buildAgentRuntimeEnvironment } = await import(join(GATEWAY_SOURCE, "agent-launcher.ts"));
  const { codexNativeEnvironment } = await import(join(GATEWAY_SOURCE, "ai-providers/codex-native-environment.ts"));
  const { createNativeCodexRuntime } = await import(join(GATEWAY_SOURCE, "server/native-codex-runtime.ts"));
  const { readSavedProviderSettingsConfiguration } = await import(join(GATEWAY_SOURCE, "ai-providers/provider-settings-persistence.ts"));
  const readSaved = (): Promise<SavedSettings | null> =>
    readSavedProviderSettingsConfiguration(join(home, "system", "ai-providers", "settings.json"));
  const configuredOwner = env.get("MATRIX_USER_ID") ?? env.get("MATRIX_CLERK_USER_ID");
  const ownerIds = configuredOwner ? [configuredOwner] : env.get("NODE_ENV") === "production" ? [] : ["default"];
  const runtime = createNativeCodexRuntime({
    homePath: home, executable, ownerIds,
    environment: () => codexNativeEnvironment(home, buildAgentRuntimeEnvironment(home), env.get("CODEX_HOME")),
    profileGuard: { assertReadable: async () => undefined },
    getSettings: () => ({ getSnapshot: admissionSnapshot(readSaved) }) as never,
    getRuntime: () => null,
  });
  return { runtime, ownerIds, readSaved };
}

async function codexAdmissionReady(home: string, executable: string, env: Map<string, string>): Promise<Check> {
  const id = "codex.admission_ready";
  const fail = (reason: AdmissionReason, note?: string): Check => ({ id, ok: false, reason, ...(note ? { note } : {}) });
  const { nativeAccountLegacyPrincipalFingerprint, nativeAccountPrincipalFingerprint, verifyNativeAccountMetadata } =
    await import(join(GATEWAY_SOURCE, "ai-providers/native-account-metadata-binding.ts"));
  const { readCodexConsentAlias, savedCodexConsentMatches } = await import(join(GATEWAY_SOURCE, "coding-agents/codex-consent-alias.mjs"));
  const providers = join(home, "system", "ai-providers");
  // The only principal the gateway admits, and the gateway's native Codex runtime.
  const { runtime, ownerIds, readSaved } = await nativeCodexComposition(home, executable, env);
  if (!ownerIds.length) return fail("unavailable", "no_runtime_owner");

  let reason: AdmissionReason | undefined;
  let note: string | undefined;
  let hazard = sessionIndexHazard(join(providers, "codex-execution-sessions.json"));
  if (entryPresent(join(providers, "codex-execution-revocation.json"))) reason = "revoked";
  let row: CodexRow | undefined;
  try {
    const rows = (await readSaved())?.harnesses.filter((entry) => entry.harness === "codex") ?? [];
    row = rows.length === 1 ? rows[0] : undefined;
    if (!rows.length || (row && (!row.nativeAccountGeneration || row.nativeAccountConsentRevision === undefined))) reason ??= "no_consent_row";
  } catch (error: unknown) {
    reason ??= "unavailable";
    note = `settings_unreadable_${errorCode(error).toLowerCase()}`;
  }
  if (!reason && row?.nativeAccountGeneration) {
    const observed = await runtime.readAccount({ includeUsage: false });
    const now = Date.now();
    if (!observed || observed.authMethod !== "terminal") reason = "native_account_unavailable";
    else if (!(Date.parse(observed.checkedAt) <= now && Date.parse(observed.staleAfter) > now)) reason = "native_proof_stale";
    else {
      const verified = await verifyNativeAccountMetadata(observed);
      if (!verified) reason = "native_account_unavailable";
      else {
        const current = nativeAccountPrincipalFingerprint(verified);
        let alias = null;
        try {
          alias = await readCodexConsentAlias(home);
        } catch (error: unknown) {
          reason = "unavailable";
          note = `consent_alias_unreadable_${errorCode(error).toLowerCase()}`;
        }
        if (!reason && !savedCodexConsentMatches(row.nativeAccountGeneration, current, alias, nativeAccountLegacyPrincipalFingerprint(verified))) {
          reason = "principal_mismatch";
        } else if (!reason && !savedCodexConsentMatches(row.nativeAccountGeneration, current, alias)) hazard ??= "legacy_consent_upgrade_pending";
      }
    }
  }
  if (hazard) return fail(reason ?? "unavailable", hazard);
  try {
    const binding = await runtime.admission.start(ownerIds[0]);
    // A native subscription admission always binds; the API-key paths return none and are not this fixture.
    return typeof binding === "string" ? { id, ok: true } : fail(reason ?? "unavailable", note ?? "admitted_without_native_binding");
  } catch (error: unknown) {
    return fail(reason ?? "unavailable", note ?? `admission_refused_${errorCode(error).toLowerCase()}`);
  }
}

type AccountProvenReason = "consent_not_ready" | "account_unproven" | "wrong_kind" | "no_pool_member" | "read_failed";
const NATIVE_CODEX_ACCOUNT = "owner_codex";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * The owner's pool, read through the gateway's own lookup (createAccountSwitcher().findPoolMember over
 * AccountPoolRepository), on a read-only session of the gateway's owner database. Only a loopback or Unix-socket
 * database is opened (no network). Tables are never created: a missing pool policy means pools are not installed.
 */
async function codexPoolMember(env: Map<string, string>, home: string): Promise<"found" | "missing" | "not_installed" | "no_owner_database" | "owner_database_not_local"> {
  const databaseUrl = env.get("DATABASE_URL");
  if (!databaseUrl) return "no_owner_database";
  let url: URL;
  try { url = new URL(databaseUrl); } catch (error: unknown) {
    if (error instanceof TypeError) return "owner_database_not_local";
    throw error;
  }
  const socketHost = url.searchParams.get("host");
  const local = (url.hostname === "" && (!socketHost || socketHost.startsWith("/"))) || LOOPBACK_HOSTS.has(url.hostname);
  if (!local || (socketHost && !socketHost.startsWith("/"))) return "owner_database_not_local";
  const pg = (await import("pg")).default;
  const { Kysely, PostgresDialect, sql } = await import("kysely");
  const { AccountPoolRepository } = await import(join(GATEWAY_SOURCE, "ai-accounts/repository.ts"));
  const { createAccountSwitcher } = await import(join(GATEWAY_SOURCE, "ai-accounts/switch-events.ts"));
  const db = new Kysely<any>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: databaseUrl, max: 1,
    connectionTimeoutMillis: 5_000, statement_timeout: 5_000, options: "-c default_transaction_read_only=on" }) }) });
  try {
    const installed = await sql<{ policy: string | null }>`SELECT to_regclass('ai_account_pool_policy')::text AS policy,
      to_regclass('ai_account_pool_members')::text AS members`.execute(db);
    const row = installed.rows[0] as { policy: string | null; members: string | null } | undefined;
    if (!row?.policy || !row.members) return "not_installed";
    const policy = await db.selectFrom("ai_account_pool_policy").select("harness").where("harness", "=", "codex").executeTakeFirst();
    if (!policy) return "not_installed";
    const pool = new AccountPoolRepository(db);
    const switcher = createAccountSwitcher({ homePath: home, pool: async () => pool, events: async () => null, env: {} });
    return await switcher.findPoolMember("codex", NATIVE_CODEX_ACCOUNT) ? "found" : "missing";
  } finally {
    await db.destroy();
  }
}

/**
 * codex.account_proven: the account a Codex Chat run on QA Main would record at admission, through the gateway's own
 * run account proof (createChatRunAccountProof + proveRunAccount) over a real ProviderSettingsStore. The store reads
 * the canonical V3 inventory (AiProviderService, file-backed) and the native Codex identity from the SAME native runtime
 * codex.admission_ready builds; it has no coordinators, never recovers a native connection and never probes usage.
 * Read-only: the store runs on a private copy of the saved Provider Settings, so any reconciliation lands in the
 * copy. Its driver inventory runs only the verified fake (`codex --version`); other agents are reported missing
 * without running. Reason codes only: no account ids, emails, principals or database values are reported.
 */
async function codexAccountProven(home: string, executable: string, env: Map<string, string>, requirePool: boolean): Promise<Check> {
  const id = "codex.account_proven";
  const fail = (reason: AccountProvenReason, note?: string): Check => ({ id, ok: false, reason, ...(note ? { note } : {}) });
  const { runtime, readSaved } = await nativeCodexComposition(home, executable, env);
  // Before Settings saves the native login's consent (runbook step 5), the proof cannot hold: say so distinctly.
  let saved: SavedSettings | null;
  try {
    saved = await readSaved();
  } catch (error: unknown) {
    return fail("read_failed", `settings_unreadable_${errorCode(error).toLowerCase()}`);
  }
  const rows = saved?.harnesses.filter((row) => row.harness === "codex") ?? [];
  if (rows.length !== 1 || !rows[0]!.nativeAccountGeneration || rows[0]!.nativeAccountConsentRevision === undefined) {
    return fail("consent_not_ready");
  }

  const { mkdtemp, copyFile, mkdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  let modules;
  try {
    // The Settings store and the run proof import the built kernel package (`bun run test:prepare` builds it).
    modules = await Promise.all([
      import(join(GATEWAY_SOURCE, "ai-providers/provider-settings-store.ts")), import(join(GATEWAY_SOURCE, "ai-providers/service.ts")),
      import(join(GATEWAY_SOURCE, "ai-providers/codex-native-key-readiness.ts")), import(join(GATEWAY_SOURCE, "ai-providers/provider-driver-inventory.ts")),
      import(join(GATEWAY_SOURCE, "agent-launcher.ts")), import(join(GATEWAY_SOURCE, "coding-agents/codex-consent-alias.mjs")),
      import(join(GATEWAY_SOURCE, "chat/run-account-proof.ts")),
    ]);
  } catch (error: unknown) {
    return fail("read_failed", `gateway_modules_unavailable_${errorCode(error).toLowerCase()}`);
  }
  const [{ ProviderSettingsStore }, { AiProviderService }, { createCodexNativeKeyReadinessReader }, { createProviderDriverInventoryReader },
    { createAgentLauncher }, { CODEX_CONSENT_ALIAS_PATH }, { createChatRunAccountProof, proveRunAccount }] = modules;

  const scratch = await mkdtemp(join(tmpdir(), "qa-account-proven-"));
  try {
    const copyHome = join(scratch, "home");
    await mkdir(join(copyHome, "system", "ai-providers"), { recursive: true });
    for (const relative of ["system/ai-providers/settings.json", CODEX_CONSENT_ALIAS_PATH]) {
      try {
        await copyFile(join(home, relative), join(copyHome, relative));
      } catch (error: unknown) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
    }
    // server.ts agentCredentialLauncher detection, restricted to the verified fake.
    const launcher = createAgentLauncher({ cwd: home, runtimeHome: home, codexExecutable: executable,
      runCommand: async (command: string, args: string[], options: { cwd: string; timeout: number; env: Record<string, string> }) => {
        if (command !== executable) throw Object.assign(new Error("not probed by the preflight"), { code: "ENOENT" });
        const { execFile } = await import("node:child_process");
        const { promisify } = await import("node:util");
        const { stdout, stderr } = await promisify(execFile)(command, args, { cwd: options.cwd, timeout: options.timeout,
          encoding: "utf-8", maxBuffer: 1024 * 1024, env: { ...process.env, ...options.env } });
        return { stdout, stderr };
      } });
    const store = new ProviderSettingsStore({
      homePath: copyHome, privateRootPath: join(scratch, "private"),
      providerSnapshotReader: new AiProviderService({
        homePath: home, exposeClaudeProfileAccount: true,
        codexNativeKeyReadiness: createCodexNativeKeyReadinessReader({ homePath: home }),
        driverInventory: createProviderDriverInventoryReader({
          detectAgentInstallations: launcher.detectAgentInstallations,
          // Hermes and OpenClaw runtimes are not part of a Codex run's account.
          runtimeSource: async () => ({ runtime: { options: [] } }) as never,
        }),
      }),
      codexNativeAccountMetadataReader: runtime.readAccount,
    });
    const proof = createChatRunAccountProof(store);
    // proveRunAccount records an unreadable Settings snapshot as unverified; read once directly to tell them apart.
    let view: Awaited<ReturnType<typeof proof.read>>;
    try {
      view = await proof.read({ nativeAccountHarness: "codex" });
    } catch (error: unknown) {
      return fail("read_failed", `settings_read_${errorCode(error).toLowerCase()}`);
    }
    if (await proveRunAccount(proof, { driverKind: "codex", id: "codex_default" }) !== NATIVE_CODEX_ACCOUNT) return fail("account_unproven");
    if (view.kindOf(NATIVE_CODEX_ACCOUNT) !== "personal_subscription") return fail("wrong_kind");
  } catch (error: unknown) {
    return fail("read_failed", errorCode(error).toLowerCase());
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  let member: Awaited<ReturnType<typeof codexPoolMember>>;
  try {
    member = await codexPoolMember(env, home);
  } catch (error: unknown) {
    return fail("read_failed", `pool_${errorCode(error).toLowerCase()}`);
  }
  if (member === "found") return { id, ok: true, note: "pool_member_found" };
  if (member === "missing") return fail("no_pool_member");
  const note = member === "not_installed" ? "pools_not_installed" : member;
  if (requirePool) return fail("no_pool_member", note);
  return { id, ok: true, note: member === "not_installed" ? "pools_not_installed" : `pool_member_not_checked_${member}` };
}

/** A probe child that never runs anything: resolveClaudeNativeProtocol keeps the resolved command. */
function noExecSpawn() {
  const child = Object.assign(new EventEmitter(), {
    stdin: null, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => undefined,
  });
  setImmediate(() => { child.emit("exit", 0, null); child.emit("close"); });
  return child;
}

export async function runPreflight(pid: number, source: Source = "codex", options: { requirePool?: boolean } = {}): Promise<{ ok: boolean; checks: Check[] }> {
  const checks: Check[] = [];
  const harnesses = [source, "pi"] as const;
  const env = readGatewayEnvironment(pid);
  const prefix = realOrNull(env.get("MATRIX_NODE_PREFIX"));
  const home = realOrNull(env.get("MATRIX_HOME"));
  const identity = readIdentity(prefix);

  // Gateway identity: the QA Main runtime the fakes were installed for.
  let identityReason: string | undefined;
  if (env.get("MATRIX_HANDLE") !== QA_HANDLE) identityReason = "handle_not_qa";
  else if (!identity) identityReason = "no_qa_fake_install_in_gateway_prefix";
  else if (identity.prefix !== prefix) identityReason = "prefix_mismatch";
  else if (!home || !identity.homes.some((entry) => entry.path === home && entry.slot === env.get("MATRIX_RUNTIME_SLOT"))) {
    identityReason = "home_or_slot_not_registered";
  } else {
    try {
      if (JSON.parse(readFileSync(join(home, "system", "handle.json"), "utf8")).handle !== QA_HANDLE) identityReason = "home_handle_not_qa";
    } catch (error: unknown) {
      identityReason = `home_handle_unreadable_${errorCode(error).toLowerCase()}`;
    }
  }
  checks.push({ id: "gateway.identity", ok: !identityReason, ...(identityReason ? { reason: identityReason } : {}) });

  const credentials = [...env.keys()].filter((name) => CREDENTIAL_NAME.test(name)).sort();
  checks.push({ id: "gateway.credentials", ok: credentials.length === 0, names: credentials,
    ...(credentials.length ? { reason: "provider_credential_variables_present" } : {}) });
  // The Provider V3 Claude usage reader calls api.anthropic.com when a Claude OAuth credential file exists; the
  // fixture window must never have one in the runtime home (qa-env). Existence only: the file is never opened or read.
  // Harness launches and usage probes run with HOME set to the runtime home (MATRIX_HOME), not the gateway's own HOME.
  const claudeCredentialFiles = home ? [join(home, ".claude", ".credentials.json")].filter((path) => existsSync(path)) : [];
  checks.push({ id: "gateway.claude_oauth_credentials_absent", ok: claudeCredentialFiles.length === 0,
    ...(claudeCredentialFiles.length ? { names: claudeCredentialFiles, reason: "claude_credentials_file_present" } : {}) });
  const fundedOn = FUNDED_OFF.filter((name) => env.get(name) !== "false");
  checks.push({ id: "gateway.funded_ai", ok: fundedOn.length === 0, names: fundedOn,
    ...(fundedOn.length ? { reason: "must_be_exactly_false" } : {}) });

  // Installed files: exactly what the installer recorded, and exactly the reviewed source here.
  const recorded = identity?.sha256 ?? {};
  const expectedFiles = [...harnesses.map((harness) => `bin/${harness}`),
    ...RUNTIME_FILES.map((file) => `lib/${INSTALL_DIRECTORY}/${file}`)];
  const hashMismatch: string[] = [];
  const sourceMismatch: string[] = [];
  for (const relative of expectedFiles) {
    let installed: string | null = null;
    try {
      installed = prefix ? sha256(join(prefix, relative)) : null;
    } catch (error: unknown) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    if (!installed || recorded[relative] !== installed) hashMismatch.push(relative);
    if (relative.startsWith("lib/") && installed !== sha256(join(SOURCE_DIRECTORY, relative.split("/").at(-1)!))) {
      sourceMismatch.push(relative);
    }
  }
  checks.push({ id: "install.hashes", ok: hashMismatch.length === 0, names: hashMismatch,
    ...(hashMismatch.length ? { reason: "missing_or_changed_since_install" } : {}) });
  checks.push({ id: "install.reviewed_source", ok: sourceMismatch.length === 0, names: sourceMismatch,
    ...(sourceMismatch.length ? { reason: "differs_from_this_checkout" } : {}) });

  // Resolution through the gateway's own code, under the gateway's environment.
  for (const name of ["PATH", "MATRIX_NODE_PREFIX", "MATRIX_HOME"]) {
    const value = env.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  const { buildAgentRuntimeEnvironment } = await import(join(GATEWAY_SOURCE, "agent-launcher.ts"));
  const { buildClaudeChatLaunch, claudeChatLaunchEnvironment } = await import(join(GATEWAY_SOURCE, "chat/claude-chat-launch.ts"));
  const { resolveClaudeNativeProtocol } = await import(join(GATEWAY_SOURCE, "chat/claude-native-protocol.ts"));
  const { resolveClaudeNativeExecutable } = await import(join(GATEWAY_SOURCE, "ai-providers/claude-native-executable.ts"));
  const { buildPiChildEnvironment, resolvePiCommand } = await import(join(GATEWAY_SOURCE, "coding-agents/pi-process-environment.ts"));
  const { resolveWorkspaceProviderRuntime } = await import(join(GATEWAY_SOURCE, "coding-agents/workspace-provider-config.ts"));
  const runtimeHome = home ?? env.get("MATRIX_HOME") ?? "/nonexistent-matrix-home";
  const gatewayEnvironment = Object.fromEntries(env);

  const expectFake = (id: string, harness: Source | "pi", resolve: () => string, also?: () => string) => {
    const expected = identity ? join(identity.prefix, "bin", harness) : null;
    let resolved: string | undefined;
    let reason: string | undefined;
    try {
      resolved = resolve();
      reason = !expected ? "no_qa_fake_install"
        : realOrNull(resolved) === null ? "resolves_to_a_missing_binary"
          : realOrNull(resolved) !== expected ? "resolves_to_another_binary"
            : also !== undefined && realOrNull(also()) !== expected ? "catalog_resolves_to_another_binary" : undefined;
    } catch (error: unknown) {
      reason = `unresolvable_${errorCode(error).toLowerCase()}`;
    }
    checks.push({ id, ok: !reason, ...(resolved ? { resolved } : {}), ...(reason ? { reason } : {}) });
  };

  // The workspace providers the gateway composes into Chat (server.ts resolveWorkspaceProviderRuntime).
  let providers: string[] = [];
  try {
    providers = resolveWorkspaceProviderRuntime(gatewayEnvironment).agents;
  } catch (error: unknown) {
    checks.push({ id: "gateway.workspace_providers", ok: false, reason: `invalid_${errorCode(error).toLowerCase()}` });
  }
  if (!checks.some((check) => check.id === "gateway.workspace_providers")) {
    const missing = harnesses.filter((harness) => !providers.includes(harness));
    checks.push({ id: "gateway.workspace_providers", ok: missing.length === 0, names: missing,
      ...(missing.length ? { reason: "source_and_pi_must_be_enabled" } : {}) });
  }

  if (source === "codex") {
    const { resolveCodexNativeExecutable } = await import(join(GATEWAY_SOURCE, "ai-providers/codex-native-terminal-command.ts"));
    const { codexNativeEnvironment } = await import(join(GATEWAY_SOURCE, "ai-providers/codex-native-environment.ts"));
    const { codexProviderControlPath } = await import(join(GATEWAY_SOURCE, "coding-agents/codex-control-client.ts"));
    expectFake("resolve.chat.codex", "codex", () => {
      const executable = resolveWorkspaceProviderRuntime({ ...gatewayEnvironment,
        MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS: "codex" }).codexExecutable;
      if (!executable) throw new Error("codex_not_configured");
      return executable;
    });
    expectFake("resolve.settings.codex", "codex", () => resolveCodexNativeExecutable(runtimeHome),
      () => resolveCodexNativeExecutable(runtimeHome, codexNativeEnvironment(runtimeHome, buildAgentRuntimeEnvironment(runtimeHome))));
    // The gateway resolves the socket with its own uid and env (d30c09fc87); read-only here (create is never set).
    const probeSession = `sess_${"0".repeat(8)}-${"0".repeat(4)}-${"0".repeat(4)}-${"0".repeat(4)}-${"0".repeat(12)}`;
    const gatewayUid = statSync(`/proc/${pid}`).uid;
    const tmpRoot = env.get("TMPDIR") || "/tmp";
    const pathOptions = { env: { XDG_RUNTIME_DIR: env.get("XDG_RUNTIME_DIR") }, uid: gatewayUid, tmpRoot };
    const { CodexControlPathUnavailable, codexRuntimeControlSocketName } = await import(join(GATEWAY_SOURCE, "coding-agents/codex-control-path.mjs"));
    const socketCheck = (socket: string, extra: Partial<Check> = {}): Check => {
      const bytes = Buffer.byteLength(socket);
      return { id: "gateway.codex_control_socket", ok: bytes <= UNIX_SOCKET_PATH_MAX_BYTES, resolved: socket, ...extra,
        ...(bytes > UNIX_SOCKET_PATH_MAX_BYTES ? { ok: false, reason: `socket_path_${bytes}_bytes_exceeds_${UNIX_SOCKET_PATH_MAX_BYTES}` } : {}) };
    };
    try {
      checks.push(socketCheck(await codexProviderControlPath(runtimeHome, probeSession, pathOptions)));
    } catch (error: unknown) {
      if (!(error instanceof CodexControlPathUnavailable)) throw error;
      // No usable runtime directory yet. Missing is fine (the first launch creates it 0700); present but not
      // owner-private 0700 is a failure, because the gateway would refuse it too.
      const xdg = env.get("XDG_RUNTIME_DIR");
      const xdgPrivate = (() => {
        if (!xdg) return false;
        try { const info = lstatSync(xdg); return info.isDirectory() && info.uid === gatewayUid && (info.mode & 0o777) === 0o700; } catch (error: unknown) {
          if (errorCode(error) !== "ENOENT") throw error;
          return false;
        }
      })();
      const directory = xdgPrivate ? join(xdg!, "matrix-codex") : join(tmpRoot, `matrix-codex-${gatewayUid}`);
      const socket = join(directory, codexRuntimeControlSocketName(runtimeHome, probeSession));
      checks.push(existsSync(directory)
        ? { id: "gateway.codex_control_socket", ok: false, resolved: socket, reason: "runtime_dir_not_owner_private_0700" }
        : socketCheck(socket, { note: "runtime_dir_created_0700_at_first_codex_launch" }));
    }
    const chatCodex = checks.find((check) => check.id === "resolve.chat.codex")?.resolved;
    const verifiedFake = Boolean(home && chatCodex && ADMISSION_PREREQUISITES.every((id) => checks.find((check) => check.id === id)?.ok));
    checks.push(verifiedFake
      ? await codexAdmissionReady(home!, chatCodex!, env)
      : { id: "codex.admission_ready", ok: false, reason: "native_account_unavailable", note: "not_run_codex_is_not_the_verified_fake" });
    checks.push(verifiedFake
      ? await codexAccountProven(home!, chatCodex!, env, options.requirePool === true)
      : { id: "codex.account_proven", ok: false, reason: "account_unproven", note: "not_run_codex_is_not_the_verified_fake" });
  } else {
    const launch = buildClaudeChatLaunch({
      input: { executionRoot: runtimeHome, selection: { instanceId: "claude_code_default", model: "claude-sonnet-5" }, interactionMode: "default" },
      homePath: runtimeHome, prompt: "preflight", permissionMode: "default", matrixCustomMcp: false, matrixCustomMcpScope: "chat_discovery",
    });
    const runEnv = claudeChatLaunchEnvironment(launch, buildAgentRuntimeEnvironment(runtimeHome));
    const protocol = await resolveClaudeNativeProtocol({ command: launch.command, cwd: launch.cwd, env: runEnv,
      signal: AbortSignal.timeout(10_000), spawnFn: noExecSpawn as never });
    expectFake("resolve.chat.claude", "claude", () => protocol.command);
    expectFake("resolve.settings.claude", "claude", () => resolveClaudeNativeExecutable(runtimeHome));
  }
  expectFake("resolve.chat.pi", "pi", () => resolvePiCommand(undefined, undefined));
  expectFake("resolve.settings.pi", "pi", () => resolvePiCommand(undefined, buildPiChildEnvironment(buildAgentRuntimeEnvironment(runtimeHome))),
    () => resolvePiCommand(undefined, buildPiChildEnvironment({ HOME: runtimeHome })));
  if (identity && !harnesses.every((harness) => identity.harnesses?.includes(harness))) {
    checks.push({ id: "install.harnesses", ok: false, reason: `${source}_and_pi_must_be_installed` });
  }
  return { ok: checks.every((check) => check.ok), checks };
}

if (process.argv[1] && realOrNull(process.argv[1]) === realOrNull(fileURLToPath(import.meta.url))) {
  const index = process.argv.indexOf("--gateway-pid");
  const pid = Number(index > 0 ? process.argv[index + 1] : NaN);
  const sourceIndex = process.argv.indexOf("--source");
  const source = sourceIndex > 0 ? process.argv[sourceIndex + 1] : "codex";
  if (!Number.isSafeInteger(pid) || pid <= 1 || (source !== "codex" && source !== "claude")) {
    process.stderr.write("usage: preflight.mts --gateway-pid <QA Main gateway pid> [--source codex|claude] [--require-pool]\n");
    process.exit(2);
  }
  try {
    const report = await runPreflight(pid, source, { requirePool: process.argv.includes("--require-pool") });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.stderr.write(report.ok ? "preflight: OK, the fixture may be enabled\n"
      : `preflight: FAILED (${report.checks.filter((check) => !check.ok).map((check) => check.id).join(", ")}); do not enable the fixture\n`);
    process.exit(report.ok ? 0 : 1);
  } catch (error: unknown) {
    process.stderr.write(`preflight: FAILED (could not complete: ${errorCode(error)}); do not enable the fixture\n`);
    process.exit(1);
  }
}
