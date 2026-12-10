import { codexNativeGenerationSource, createCodexCredentialFileEvidenceReader, type CodexCredentialFileEvidence } from "./codex-credential-file-proof.js";
import { bindNativeAccountMetadata } from "./native-account-metadata-binding.js";
import { recordCodexIdentityReuse } from "../chat/send-timing.js";
import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from "node:child_process";
import { lstat, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod/v4";
import type { ProviderAccessSource, ProviderAccount, ProviderAllowanceWindow } from "@matrix-os/contracts";

export interface CodexNativeAccountMetadata {
  accountLabel: string;
  connectionDetails?: ProviderAccount["connectionDetails"];
  authMethod: "api_key" | "terminal";
  checkedAt: string;
  staleAfter: string;
  usage?: Extract<ProviderAccessSource["usage"], { kind: "subscription_allowance" }>;
}
const AccountSchema = z.object({ account: z.discriminatedUnion("type", [
  z.object({ type: z.literal("chatgpt"), email: z.email().max(120), planType: z.string().max(64).optional(), id: z.string().max(160).optional() }),
  z.object({ type: z.literal("apiKey") }),
]).nullable() });
const WindowSchema = z.object({ usedPercent: z.number().finite().min(0).max(100), windowDurationMins: z.number().int().positive().max(525600), resetsAt: z.number().int().positive().max(253402300799).nullable().optional() });
const LimitsSchema = z.object({ rateLimits: z.unknown().optional(), rateLimitsByLimitId: z.record(z.string(), z.unknown()).nullable().optional() });
const BucketSchema = z.object({ primary: z.unknown(), secondary: z.unknown().optional() });

/** Only approved identity and validated windows from the Codex product bucket cross this boundary. */
export function normalizeCodexNativeAccountMetadata(accountRaw: unknown, limitsRaw: unknown, now: Date): CodexNativeAccountMetadata | null {
  const parsed = AccountSchema.safeParse(accountRaw);
  if (!parsed.success || !parsed.data.account) return null;
  const account = parsed.data.account;
  const checkedAt = now.toISOString();
  const value: CodexNativeAccountMetadata = {
    accountLabel: account.type === "chatgpt" ? account.email : "API key",
    authMethod: account.type === "chatgpt" ? "terminal" : "api_key",
    checkedAt, staleAfter: new Date(now.getTime() + 30_000).toISOString(),
  };
  if (account.type !== "chatgpt") return value;
  const plans = { free: "ChatGPT Free", go: "ChatGPT Go", plus: "ChatGPT Plus", pro: "ChatGPT Pro", team: "ChatGPT Team", business: "ChatGPT Business", enterprise: "ChatGPT Enterprise", edu: "ChatGPT Edu" } as const;
  const plan = account.planType && Object.hasOwn(plans, account.planType)
    ? plans[account.planType as keyof typeof plans] : undefined;
  value.connectionDetails = { email: account.email, ...(plan ? { planName: plan } : {}) };
  const limits = LimitsSchema.safeParse(limitsRaw);
  if (!limits.success) return value;
  const bucket = BucketSchema.safeParse(limits.data.rateLimitsByLimitId
    ? limits.data.rateLimitsByLimitId.codex : limits.data.rateLimits);
  if (!bucket.success) return value;
  const windows: ProviderAllowanceWindow[] = [];
  for (const raw of [bucket.data.primary, bucket.data.secondary]) {
    const parsed = WindowSchema.safeParse(raw);
    if (!parsed.success) continue;
    const {usedPercent, windowDurationMins: minutes, resetsAt: seconds} = parsed.data;
    if (seconds != null && seconds * 1000 <= now.getTime()) continue;
    const id = minutes === 300 ? "five_hour" : minutes === 10080 ? "seven_day" : "minutes_" + minutes;
    if (windows.some(window => window.id === id)) continue;
    const label = minutes === 300 ? "5h" : minutes === 10080 ? "Weekly" : minutes + " min";
    windows.push({ id, label, usedBasisPoints: Math.round(usedPercent * 100),
      resetsAt: seconds == null ? null : new Date(seconds * 1000).toISOString() });
  }
  const summary = windows[0];
  if (!summary) return value;
  value.usage = { kind: "subscription_allowance", authority: "provider_allowance", state: "current", scope: "account",
    usedBasisPoints: summary.usedBasisPoints, resetsAt: summary.resetsAt, asOf: checkedAt, windows };
  return value;
}

export interface CodexNativeAccountReadOptions {
  /** Server-only canonical completion: fresh identity, never a quota refresh. */
  purpose?: "native_completion";
  /** Identity admission never depends on optional allowance metadata. */
  includeUsage?: boolean;
}
export type CodexNativeObservationState = "observed" | "signed_out" | "changed" | "unavailable";
export interface CodexNativeAccountObservation { metadata: CodexNativeAccountMetadata | null; state: CodexNativeObservationState }
export interface CodexNativeAccountMetadataReader {
  (options?: CodexNativeAccountReadOptions): Promise<CodexNativeAccountMetadata | null>;
  /** Internal classification, never a credential or authorization receipt. */
  observeIdentity?: () => Promise<CodexNativeAccountObservation>;
  /** Private outcome of the final proof; unavailable by default, never authority. */
  identityFailureState?: (metadata: CodexNativeAccountMetadata) => CodexNativeObservationState;
  /** Drop any reusable admission identity (login, logout, executable change). */
  invalidateIdentity?: () => void;
}

/**
 * Upper bound for admission identity reuse, counted from the last app-server
 * proof. Within it, a reused identity is served as a new 30 s observation only
 * after the credential file digest, executable, and Codex config are rechecked.
 */
export const CODEX_IDENTITY_REUSE_MAX_MS = 10 * 60_000;
const OBSERVATION_FRESHNESS_MS = 30_000;

const statIdentity = (info: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }) =>
  `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;

/**
 * Stat identity of the Codex config (credential store backend lives there);
 * absent is its own state. A symlinked config also fingerprints its target, so
 * editing the target is noticed even though the link itself is unchanged.
 */
async function defaultConfigFingerprint(path: string): Promise<string | null> {
  try {
    const link = await lstat(path);
    if (!link.isSymbolicLink()) return statIdentity(link);
    return `${statIdentity(link)}>${statIdentity(await stat(path))}`;
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error)) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    console.warn("[provider-settings] Codex config fingerprint unavailable:", error.name);
    return null;
  }
}

async function defaultExecutableFingerprint(executable: string): Promise<string | null> {
  // A bare command name has no stable file to compare; treat it as one fixed identity.
  if (!isAbsolute(executable)) return `command:${executable}`;
  try {
    const info = await stat(executable);
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error)) throw error;
    console.warn("[provider-settings] Codex executable fingerprint unavailable:", error.name);
    return null;
  }
}

type SpawnProcess = (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams;

/** Runtime-bound reader: quota reads are rate-limited; reuse requires fresh private identity proof. */
export function createCodexNativeAccountMetadataReader(input: {
  executable: string; cwd: string; environment: Record<string, string>; now?: () => Date;
  timeoutMs?: number; terminateGraceMs?: number; spawnProcess?: SpawnProcess;
  readCredentialFileProof?: () => Promise<string | null>;
  /** Exact bytes plus stable account identity; preferred over `readCredentialFileProof`. */
  readCredentialFileEvidence?: () => Promise<CodexCredentialFileEvidence | null>;
  /**
   * Opt-in, owner-reviewed: reuse one file-backed private identity proof for up
   * to this long after the app-server proved it (capped at
   * CODEX_IDENTITY_REUSE_MAX_MS) instead of spawning an app-server per
   * observe/verify. Every reuse rechecks the auth.json digest, executable, and
   * config fingerprints; past the 30 s observation freshness the identity is
   * restamped as a new observation without allowance usage. Off (0) by
   * default. Runner-side native account proofs remain the execution authority.
   */
  identityReuseMs?: number;
  readExecutableFingerprint?: () => Promise<string | null>;
  readConfigFingerprint?: () => Promise<string | null>;
}): CodexNativeAccountMetadataReader {
  if (!input.environment.HOME || input.environment.HOME !== input.cwd) throw new Error("Native account runtime scope is required");
  const injectedProof = input.readCredentialFileProof;
  const readCredentialFileEvidence = input.readCredentialFileEvidence ?? (injectedProof
    ? async () => { const proof = await injectedProof(); return proof ? { proof, identity: null } : null; }
    : createCodexCredentialFileEvidenceReader({ homePath: input.cwd, codexHome: input.environment.CODEX_HOME, allowApiKey: true }));
  const readCredentialFileProof = async () => (await readCredentialFileEvidence())?.proof ?? null;
  let pending: Promise<CodexNativeAccountMetadata | null> | null = null;
  let identityPending: Promise<CodexNativeAccountObservation> | null = null;
  let completionPending: Promise<CodexNativeAccountMetadata | null> | null = null;
  let cached: CodexNativeAccountMetadata | null = null;
  let blockedUntilExit = false;
  let lastStartedAt = -Infinity;
  let verification: Promise<CodexNativeAccountMetadata | null> | null = null;
  const principals = new WeakMap<CodexNativeAccountMetadata, string>();
  const identityFailures = new WeakMap<CodexNativeAccountMetadata, CodexNativeObservationState>();
  const verificationObservations = new WeakMap<Promise<CodexNativeAccountMetadata | null>, { state: CodexNativeObservationState }>();
  const reuseMs = Math.max(0, Math.min(input.identityReuseMs ?? 0, CODEX_IDENTITY_REUSE_MAX_MS));
  const readExecutableFingerprint = input.readExecutableFingerprint ?? (() => defaultExecutableFingerprint(input.executable));
  const configPath = join(resolve(input.cwd, input.environment.CODEX_HOME ?? ".codex"), "config.toml");
  const readConfigFingerprint = input.readConfigFingerprint ?? (() => defaultConfigFingerprint(configPath));
  // Executable and config identity together; null when either cannot be proven.
  const readRuntimeFingerprint = async () => {
    const [executable, config] = await Promise.all([readExecutableFingerprint(), readConfigFingerprint()]);
    return executable === null || config === null ? null : `${executable}#${config}`;
  };
  const clock = () => (input.now ?? (() => new Date()))().getTime();
  // Single entry (size cap 1): at most one reusable identity per reader, and
  // one reader per runtime owner. Replaced by each new proof, dropped on any
  // mismatch, expiry, invalidation, or failed fresh account read. Failed reads
  // never record an entry.
  let recentIdentity: { value: CodexNativeAccountMetadata; proof: string; generation: string; credentialProof: string; executable: string; provenAt: number } | null = null;
  let identityEpoch = 0;
  const withinReuse = (provenAt: number, time: number) => time >= provenAt && time - provenAt < reuseMs;
  const reusableIdentity = async (): Promise<CodexNativeAccountMetadata | null> => {
    const recent = recentIdentity;
    if (!recent || reuseMs === 0) return null;
    if (!withinReuse(recent.provenAt, clock())) {
      if (recentIdentity === recent) recentIdentity = null;
      return null;
    }
    const epoch = identityEpoch;
    const [credentialProof, executable] = await Promise.all([readCredentialFileProof(), readRuntimeFingerprint()]);
    if (epoch !== identityEpoch || recentIdentity !== recent) return null;
    const time = clock();
    if (credentialProof !== recent.credentialProof || executable !== recent.executable || !withinReuse(recent.provenAt, time)) {
      recentIdentity = null;
      return null;
    }
    if (freshAt(recent.value, time)) return recent.value;
    // The credential source is provably unchanged since the app-server proof:
    // serve it as a new observation. Allowance usage is never carried forward.
    const at = new Date(time);
    const value: CodexNativeAccountMetadata = {
      accountLabel: recent.value.accountLabel, authMethod: recent.value.authMethod,
      ...(recent.value.connectionDetails ? { connectionDetails: { ...recent.value.connectionDetails } } : {}),
      checkedAt: at.toISOString(), staleAfter: new Date(time + OBSERVATION_FRESHNESS_MS).toISOString(),
    };
    principals.set(value, recent.proof);
    bindIdentity(value, recent.proof, recent.credentialProof, true, recent.generation);
    recent.value = value;
    return value;
  };
  const freshAt = (value: CodexNativeAccountMetadata, time: number): boolean =>
    Date.parse(value.checkedAt) <= time && Date.parse(value.staleAfter) > time
    && (!value.usage?.resetsAt || Date.parse(value.usage.resetsAt) > time);
  // Bound verifier for one observation. A restamped reuse binds the same proof.
  // `generation` is the durable account identity persisted as consent (ENG-523).
  const bindIdentity = (value: CodexNativeAccountMetadata, proof: string, credentialProof: string | null, fileBackend: boolean, generation: string) => {
    bindNativeAccountMetadata(value, async () => {
      identityFailures.delete(value);
      const requestedAt = (input.now ?? (() => new Date()))().getTime();
      if (!freshAt(value, requestedAt)) {
        if (cached === value) cached = null;
        return false;
      }
      const inFlightIdentity = verification;
      let valid: boolean;
      if (inFlightIdentity) {
        const current = await inFlightIdentity;
        valid = current !== null && principals.get(current) === proof
          && freshAt(current, (input.now ?? (() => new Date()))().getTime());
        // Cleanup can keep a pre-request observation in flight.
        // Only identity sampled after this request can coalesce.
        if (!valid) recordIdentityFailure(value, current, proof, inFlightIdentity);
        if (valid && Date.parse(current!.checkedAt) <= requestedAt) valid = await verifyProof(proof, value);
      } else {
        // Public reads do not call bound verifiers: no wait cycle.
        // A full quota read is not itself the final identity proof.
        if (pending) {
          const observed = await pending;
          if (!observed || principals.get(observed) !== proof) {
            identityFailures.set(value, observed ? "changed" : "unavailable");
            return false;
          }
        }
        valid = await verifyProof(proof, value);
      }
      // File authority was explicitly established by config/read.
      // Recheck private file proof after the shared RPC handoff.
      if (valid && credentialProof) {
        try {
          valid = await readCredentialFileProof() === credentialProof;
          if (!valid) identityFailures.set(value, "changed");
        }
        catch (error: unknown) {
          if (cached === value) cached = null;
          throw error;
        }
      }
      valid = valid && freshAt(value, (input.now ?? (() => new Date()))().getTime());
      if (!valid && cached === value) cached = null;
      return valid;
    }, proof, { credentialIdentityBound: fileBackend && Boolean(credentialProof), generation });
  };
  const startVerification = (): Promise<CodexNativeAccountMetadata | null> => {
    const observation = { state: "unavailable" as CodexNativeObservationState };
    const task = read(true, observation).catch((error: unknown) => {
      cached = null;
      throw error;
    }).finally(() => { if (verification === task) verification = null; });
    verificationObservations.set(task, observation);
    verification = task;
    return task;
  };
  const recordIdentityFailure = (value: CodexNativeAccountMetadata, current: CodexNativeAccountMetadata | null,
    proof: string, task: Promise<CodexNativeAccountMetadata | null>) => {
    identityFailures.set(value, current && principals.get(current) !== proof ? "changed"
      : verificationObservations.get(task)?.state ?? "unavailable");
  };
  const verifyProof = async (proof: string, value?: CodexNativeAccountMetadata): Promise<boolean> => {
    if (reuseMs > 0) {
      const reused = await reusableIdentity();
      if (reused && principals.get(reused) === proof) return true;
    }
    const task = verification ?? startVerification();
    const current = await task;
    const valid = current !== null && principals.get(current) === proof;
    if (!valid && value) recordIdentityFailure(value, current, proof, task);
    return valid;
  };
  const read = async (identityOnly = false, observation?: { state: CodexNativeObservationState }): Promise<CodexNativeAccountMetadata | null> => {
    if (blockedUntilExit || (!identityOnly && verification)) return null;
    const startedAt = (input.now ?? (() => new Date()))().getTime();
    const waitMs = Math.max(0, 5000 - (startedAt - lastStartedAt));
    if (!identityOnly && waitMs > 0) return null;
    if (!identityOnly) lastStartedAt = (input.now ?? (() => new Date()))().getTime();
    // A fresh account read that fails or finds no account must not leave an
    // earlier proof reusable; a newer proof recorded meanwhile is kept.
    const entryAtStart = recentIdentity;
    let proven: CodexNativeAccountMetadata | null = null;
    try {
      proven = await proveAccount(identityOnly, observation);
      return proven;
    } finally {
      if (!proven && entryAtStart && recentIdentity === entryAtStart) recentIdentity = null;
    }
  };
  const proveAccount = async (identityOnly: boolean, observation?: { state: CodexNativeObservationState }): Promise<CodexNativeAccountMetadata | null> => {
    const readEpoch = identityEpoch;
    const executableAtStart = reuseMs > 0 ? await readRuntimeFingerprint() : null;
    // Tentative evidence precedes process startup: the app-server can cache
    // account state at spawn. It becomes usable only after effective file authority.
    const tentativeCredentialProof = await readCredentialFileProof();
    const child = (input.spawnProcess ?? spawn)(input.executable, ["app-server", "--stdio"], {
      cwd: input.cwd, env: Object.fromEntries(Object.entries(input.environment).filter(([key]) => ["HOME", "CODEX_HOME", "MATRIX_HOME", "PATH", "LANG", "LC_ALL", "TMPDIR", "MATRIX_NODE_PREFIX"].includes(key))), stdio: "pipe",
    });
    child.stderr.resume();
    return await new Promise(resolve => {
      let buffer = "";
      let bytes = 0;
      let credentialProof: string | null = null;
      let credentialIdentity: string | null = null;
      let fileBackend = false;
      let account: unknown;
      let accountObservedAt: Date | undefined;
      let quota: unknown;
      let sequenceOffset = 0;
      let restarted = false;
      let outcome: CodexNativeAccountMetadata | null = null;
      let finishing = false;
      let settled = false;
      let termination: NodeJS.Timeout | undefined;
      let quotaTimer: NodeJS.Timeout | undefined;
      let quotaPending = false;
      const grace = Math.max(1, Math.min(input.terminateGraceMs ?? 250, 1000));
      const settle = () => { if (settled) return; settled = true; clearTimeout(timeout); clearTimeout(termination); clearTimeout(quotaTimer); resolve(outcome); };
      const finish = (result: CodexNativeAccountMetadata | null = null) => {
        if (finishing) return;
        finishing = true; outcome = result; clearTimeout(timeout); clearTimeout(quotaTimer);
        const kill = (signal: NodeJS.Signals) => {
          try { child.kill(signal); } catch (error: unknown) {
            console.warn("[provider-settings] Native account process cleanup failed:", error instanceof Error ? error.name : "UnknownError");
          }
        };
        kill("SIGTERM");
        termination = setTimeout(() => {
          kill("SIGKILL");
          termination = setTimeout(() => { blockedUntilExit = true; outcome = null; settle(); }, grace);
          termination.unref();
        }, grace); termination.unref();
      };
      const timeout = setTimeout(() => finish(), Math.max(1, Math.min(input.timeoutMs ?? 4000, 5000))); timeout.unref();
      const send = (id: number, method: string, params: unknown) => { if (!finishing) child.stdin.write(JSON.stringify({ id, method, params }) + "\n"); };
      child.once("error", () => finish());
      const onExit = () => { blockedUntilExit = false; settle(); };
      child.once("close", onExit);
      child.once("exit", () => { if (finishing) onExit(); });
      child.stdin.on("error", () => finish());
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (finishing) return;
        bytes += Buffer.byteLength(chunk); if (bytes > 64 * 1024) { finish(); return; }
        buffer += chunk;
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
          let message: { id?: number; result?: unknown; error?: unknown; method?: unknown };
          try { message = JSON.parse(line); } catch (error) { if (error instanceof SyntaxError) { finish(); return; } throw error; }
          if (!message || typeof message !== "object" || Array.isArray(message)) { finish(); return; }
          // Initial account notification can race the first account/read reply.
          // Discard the entire in-flight identity/quota sequence and retry once
          // with new IDs. Never combine an old quota reply with a new principal.
          if (message.method === "account/updated" && accountObservedAt) {
            if (restarted) { finish(); return; }
            restarted = true; sequenceOffset = 3;
            account = undefined; quota = undefined; accountObservedAt = undefined;
            clearTimeout(quotaTimer); quotaPending = false;
            send(5, "account/read", { refreshToken: false });
            continue;
          }
          if (message.id === 1) {
            if (message.error) { finish(); return; }
            child.stdin.write(JSON.stringify({ method: "initialized", params: {} }) + "\n");
            send(8, "config/read", { includeLayers: false, cwd: input.cwd });
          } else if (message.id === 8) {
            const config = z.object({ config: z.object({ cli_auth_credentials_store: z.unknown().optional() }) }).safeParse(message.result);
            fileBackend = !message.error && config.success && config.data.config.cli_auth_credentials_store === "file";
            void (async () => {
              const evidence = fileBackend ? await readCredentialFileEvidence() : null;
              credentialProof = evidence?.proof ?? null;
              credentialIdentity = evidence?.identity ?? null;
              if (fileBackend && credentialProof !== tentativeCredentialProof) { if (observation) observation.state = "changed"; finish(); return; }
              send(2, "account/read", { refreshToken: false });
            })().catch((error: unknown) => {
              console.warn("[provider-settings] Codex private observation unavailable:", error instanceof Error ? error.name : "UnknownError");
              finish();
            });
          } else if (message.id === 2 + sequenceOffset) {
            account = message.result;
            accountObservedAt = (input.now ?? (() => new Date()))();
            if (message.error || !normalizeCodexNativeAccountMetadata(account, undefined, (input.now ?? (() => new Date()))())) {
              const missing = AccountSchema.safeParse(account);
              if (!message.error && missing.success && missing.data.account === null && observation) observation.state = "signed_out";
              finish(); return;
            }
            const kind = identityOnly ? "apiKey" : AccountSchema.parse(account).account?.type;
            if (kind !== "apiKey") {
              quotaPending = true;
              // Quota is optional. Reserve time for the final identity check even
              // when the native allowance RPC never replies.
              quotaTimer = setTimeout(() => {
                quotaPending = false;
                send(4 + sequenceOffset, "account/read", { refreshToken: false });
              }, Math.max(1, Math.min(1000, Math.floor((input.timeoutMs ?? 4000) / 2))));
              quotaTimer.unref();
            }
            send((kind === "apiKey" ? 4 : 3) + sequenceOffset, kind === "apiKey" ? "account/read" : "account/rateLimits/read", kind === "apiKey" ? { refreshToken: false } : {});
          } else if (message.id === 3 + sequenceOffset) {
            if (!quotaPending) continue;
            quotaPending = false; clearTimeout(quotaTimer);
            quota = message.error ? undefined : message.result;
            send(4 + sequenceOffset, "account/read", { refreshToken: false });
          } else if (message.id === 4 + sequenceOffset) {
            const first = AccountSchema.safeParse(account); const last = AccountSchema.safeParse(message.result);
            if (message.error || !first.success || !last.success || JSON.stringify(first.data) !== JSON.stringify(last.data)) {
              if (!message.error && first.success && last.success && observation) observation.state = last.data.account === null ? "signed_out" : "changed";
              finish(); return;
            }
            const observedAccount = account; const observedOffset = sequenceOffset;
            const finalAccountObservedAt = (input.now ?? (() => new Date()))();
            void (async () => {
              const finalCredentialProof = fileBackend ? await readCredentialFileProof() : null;
              if (finishing || observedAccount !== account || observedOffset !== sequenceOffset) return;
              if (credentialProof !== finalCredentialProof) { if (observation) observation.state = "changed"; finish(); return; }
              const value = normalizeCodexNativeAccountMetadata(observedAccount, quota, finalAccountObservedAt);
              if (value?.usage?.resetsAt && Date.parse(value.usage.resetsAt) <= (input.now ?? (() => new Date()))().getTime()) delete value.usage;
              const principal = first.data.account;
              if (value && (principal?.type === "apiKey" || principal?.type === "chatgpt" && (principal.id || credentialProof))) {
                const proof = JSON.stringify({ principal, ...(credentialProof ? { credentialProof } : {}) });
                principals.set(value, proof);
                const generation = codexNativeGenerationSource({ principal, credentialProof, credentialIdentity });
                // Only file-backed proofs can be cheaply rechecked; an invalidation
                // after this read started must not repopulate reuse.
                if (reuseMs > 0 && fileBackend && credentialProof && executableAtStart && readEpoch === identityEpoch) {
                  recentIdentity = { value, proof, generation, credentialProof, executable: executableAtStart, provenAt: finalAccountObservedAt.getTime() };
                }
                bindIdentity(value, proof, credentialProof, fileBackend, generation);
              }
              finish(value);
            })().catch((error: unknown) => {
              console.warn("[provider-settings] Codex private observation unavailable:", error instanceof Error ? error.name : "UnknownError");
              finish();
            });
          }
        }
      });
      send(1, "initialize", { clientInfo: { name: "matrix-os-settings", version: "1.0.0" }, capabilities: {} });
    });
  };
  const observeIdentity = (): Promise<CodexNativeAccountObservation> => {
    if (!identityPending) {
      const preceding = pending;
      const observation = { state: "unavailable" as CodexNativeObservationState };
      const result = (async (): Promise<CodexNativeAccountObservation> => {
        if (preceding) await preceding;
        if (verification) await verification;
        const reused = reuseMs > 0 ? await reusableIdentity() : null;
        if (reuseMs > 0) recordCodexIdentityReuse(reused ? "hit" : "miss");
        if (reused) {
          cached = reused;
          return { metadata: reused, state: "observed" };
        }
        const metadata = await read(true, observation);
        cached = metadata && principals.has(metadata) ? metadata : null;
        return { metadata, state: metadata ? "observed" : observation.state };
      })().catch((error: unknown): CodexNativeAccountObservation => {
        cached = null;
        console.warn("[provider-settings] Native identity observation unavailable:", error instanceof Error ? error.name : "UnknownError");
        return { metadata: null, state: "unavailable" };
      });
      identityPending = result;
      const task = result.then(value => value.metadata).finally(() => {
        if (pending === task) pending = null;
        if (identityPending === result) identityPending = null;
      });
      pending = task;
    }
    return identityPending;
  };
  const source: CodexNativeAccountMetadataReader = (options) => {
    if (options?.includeUsage === false && options.purpose !== "native_completion") return observeIdentity().then(value => value.metadata);
    if (options?.purpose === "native_completion") {
      if (!completionPending) {
        const preceding = pending;
        const task = (async () => {
          // Drain older ordinary/identity observations before sampling this
          // completion. Hold pending so later ordinary callers cannot overlap.
          if (preceding) await preceding;
          if (verification) await verification;
          if (!verification) startVerification();
          const value = await verification;
          cached = value && principals.has(value) && freshAt(value, (input.now ?? (() => new Date()))().getTime()) ? value : null;
          return cached;
        })().catch((error: unknown) => {
          cached = null;
          console.warn("[provider-settings] Native completion identity unavailable:", error instanceof Error ? error.name : "UnknownError");
          return null;
        }).finally(() => {
          if (pending === task) pending = null;
          if (completionPending === task) completionPending = null;
        });
        completionPending = task;
        pending = task;
      }
      return completionPending;
    }
    if (!pending) {
      const task = (async () => {
        const time = (input.now ?? (() => new Date()))().getTime();
        if (time - lastStartedAt < 5000) {
          const value = cached;
          const proof = value && principals.get(value);
          if (value && proof && freshAt(value, time) && await verifyProof(proof)
            && freshAt(value, (input.now ?? (() => new Date()))().getTime())) return value;
          cached = null;
          return null;
        }
        const value = await read();
        cached = value && principals.has(value) ? value : null;
        return value;
      })().catch((error: unknown) => {
        cached = null;
        console.warn("[provider-settings] Native account metadata unavailable:", error instanceof Error ? error.name : "UnknownError");
        return null;
      }).finally(() => { if (pending === task) pending = null; });
      pending = task;
    }
    return pending;
  };
  source.observeIdentity = observeIdentity;
  source.identityFailureState = value => identityFailures.get(value) ?? "unavailable";
  source.invalidateIdentity = () => { identityEpoch += 1; recentIdentity = null; };
  return source;
}
