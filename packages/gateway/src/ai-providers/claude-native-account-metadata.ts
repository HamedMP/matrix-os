import { resolveClaudeNativeExecutable } from "./claude-native-executable.js";
import { bindClaudeNativeSignedOut, type ClaudeNativeSignedOut } from './claude-native-signed-out.js';
import { createClaudeNativeUsageReader } from './claude-native-usage.js';
import { execFile, type ExecFileOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { z } from 'zod/v4';
import type { CodexNativeAccountMetadata } from './codex-native-account-metadata.js';
import { bindNativeAccountMetadata } from './native-account-metadata-binding.js';
import { createNativeProviderWriterLease } from './native-provider-writer-lease.js';
import type { ExistingClaudePoolProfile } from '../ai-accounts/profile-dirs.js';

/** CLI-owned subscription connection; never an inference/entitlement verdict. */
export interface ClaudeNativeAccountMetadata extends CodexNativeAccountMetadata { authMethod: 'terminal'; }
const StatusSchema = z.object({
  loggedIn: z.literal(true), authMethod: z.literal('claude.ai'), apiProvider: z.literal('firstParty'),
  email: z.email().max(120), orgId: z.string().min(1).max(160).optional(),
  subscriptionType: z.string().max(64).nullable().optional(), configDirectory: z.string().min(1).max(4096),
});
const SignedOutSchema = z.object({ loggedIn: z.literal(false), authMethod: z.literal('none'), apiProvider: z.literal('firstParty'), configDirectory: z.string().min(1).max(4096) });
type NativeStatus = z.infer<typeof StatusSchema>;
type PoolMemberEvidence = Readonly<{
  kind: 'personal_subscription' | 'team_seat' | null;
  principalFingerprint: string;
  matchesMember(memberId: string, runtimeHome: string): boolean;
}>;
const poolEvidence = new WeakMap<ClaudeNativeAccountMetadata, PoolMemberEvidence>();

/** Private native evidence. Callers must still revalidate before publishing or launching. */
export function claudePoolMemberEvidence(value: ClaudeNativeAccountMetadata | null): PoolMemberEvidence | null {
  return value ? poolEvidence.get(value) ?? null : null;
}

function exactStatus(raw: unknown, matchesDirectory: (path: string) => boolean) {
  const result = StatusSchema.safeParse(raw);
  return result.success && matchesDirectory(result.data.configDirectory) ? result.data : null;
}
export function normalizeClaudeNativeAccountMetadata(raw: unknown, home: string, now: Date): ClaudeNativeAccountMetadata | null {
  const status = exactStatus(raw, (path) => resolve(path) === join(resolve(home), '.claude'));
  return status ? nativeMetadata(status, now) : null;
}
function nativeMetadata(status: NativeStatus, now: Date): ClaudeNativeAccountMetadata {
  const plans = { pro: 'Claude Pro', max: 'Claude Max', team: 'Claude Team', enterprise: 'Claude Enterprise' } as const;
  const planName = status.subscriptionType && Object.hasOwn(plans, status.subscriptionType)
    ? plans[status.subscriptionType as keyof typeof plans] : undefined;
  return { accountLabel: status.email, authMethod: 'terminal',
    connectionDetails: { email: status.email, ...(planName ? { planName } : {}) },
    checkedAt: now.toISOString(), staleAfter: new Date(+now + 30_000).toISOString() };
}

function isolatedMemberEvidence(status: NativeStatus, profile: ExistingClaudePoolProfile): PoolMemberEvidence {
  const login = JSON.stringify([status.email.toLowerCase(), status.orgId ?? null]);
  const principalFingerprint = createHash('sha256').update(login).digest('hex');
  const work = status.orgId?.trim() && (status.subscriptionType === 'team' || status.subscriptionType === 'enterprise');
  const personal = status.subscriptionType === 'max' || status.subscriptionType === 'pro';
  return Object.freeze({
    principalFingerprint, kind: work ? 'team_seat' : personal ? 'personal_subscription' : null,
    matchesMember: (memberId: string, runtimeHome: string) => profile.memberId === memberId && profile.runtimeHome === resolve(runtimeHome),
  });
}
export type ClaudeNativeAccountMetadataReader = ((includeUsage?: boolean) => Promise<ClaudeNativeAccountMetadata | null>) & {
  readSignedOut?: () => Promise<ClaudeNativeSignedOut | null>;
  invalidate?: () => void;
};
type RunCommand = (executable: string, args: string[], options: ExecFileOptions) => Promise<{ stdout: string | Buffer }>;
const nativeCommand: RunCommand = async (executable, args, options) => await promisify(execFile)(executable, args, options);
/** Identity stays CLI-owned. Optional quota is a read-only server observation, never model admission. */
export function createClaudeNativeAccountMetadataReader(input: {
  executable: string; cwd: string; environment: Record<string, string>; now?: () => Date;
  timeoutMs?: number; runCommand?: RunCommand; assertProfileAvailable?: () => Promise<void>;
  usageReader?: ReturnType<typeof createClaudeNativeUsageReader>;
  isolatedProfile?: ExistingClaudePoolProfile;
}): ClaudeNativeAccountMetadataReader {
  const home = resolve(input.cwd);
  if (!input.environment.HOME || resolve(input.environment.HOME) !== home) throw new Error('Native account runtime scope is required');
  const profile = input.isolatedProfile;
  if (profile && profile.runtimeHome !== home) throw new Error('Native account runtime scope is required');
  const cliHome = profile?.directory ?? home;
  const assertWriterAvailable = input.assertProfileAvailable ?? (() => createNativeProviderWriterLease(cliHome).assertAvailable('claude'));
  const assertAvailable = async () => {
    await profile?.assertCurrent();
    await assertWriterAvailable();
  };
  const environment = Object.fromEntries(Object.entries(input.environment).filter(([key]) =>
    ['HOME', 'MATRIX_HOME', 'PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'MATRIX_NODE_PREFIX'].includes(key)
    && (!profile || key !== 'MATRIX_HOME')));
  // Match Settings login's default HOME resolution. An explicit override,
  // even HOME/.claude, moves the CLI's global .claude.json into that directory.
  const env = { ...environment, HOME: cliHome, ...(profile ? { CLAUDE_CONFIG_DIR: profile.directory } : {}) };
  const matchesDirectory = (path: string) => profile ? path === profile.directory : resolve(path) === join(home, '.claude');
  const now = input.now ?? (() => new Date());
  const timeout = Math.max(1, Math.min(input.timeoutMs ?? 3000, 4000));
  let readUsage = input.usageReader ?? createClaudeNativeUsageReader({homePath:home,now});
  let generation = 0;
  let pendingIdentity: Promise<ClaudeNativeAccountMetadata | null> | null = null;
  let pendingUsage: Promise<ClaudeNativeAccountMetadata | null> | null = null;
  // Native auth status is local and bounded. No cache survives an account change.
  const observe = async () => {
    await assertAvailable();
    let stdout: string | Buffer, failed = false;
    try {
      ({ stdout } = await (input.runCommand ?? nativeCommand)(input.executable === 'claude' ? resolveClaudeNativeExecutable(home, environment) : input.executable, ['auth', 'status', '--json'], {
        cwd: cliHome, env, encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 8192, windowsHide: true,
      }));
    } catch (error: unknown) {
      // CLI auth status intentionally exits 1 for authoritative logged-out JSON.
      // Timeouts, other exit codes, truncated output and signals remain unknown.
      if (!(error instanceof Error) || !('code' in error) || error.code !== 1
        || !('stdout' in error) || typeof error.stdout !== 'string'
        || !('stderr' in error) || error.stderr !== ''
        || ('signal' in error && error.signal != null) || ('killed' in error && error.killed === true)) throw error;
      stdout = error.stdout; failed = true;
    }
    await assertAvailable();
    if (Buffer.byteLength(stdout) > 8192) return null;
    const raw: unknown = JSON.parse(String(stdout));
    const signedOut = SignedOutSchema.safeParse(raw);
    if (signedOut.success && matchesDirectory(signedOut.data.configDirectory)) return signedOut.data;
    return failed ? null : exactStatus(raw, matchesDirectory);
  };
  const read = async (includeUsage: boolean) => {
      const capturedGeneration = generation;
      try {
        const status = await observe();
        if (!status?.loggedIn) return null;
        const metadata = nativeMetadata(status, now());
        if (profile) poolEvidence.set(metadata, isolatedMemberEvidence(status, profile));
        const principal = JSON.stringify({ email: status.email, orgId: status.orgId ?? null });
        // The default quota reader proves HOME/.claude only. No pool profile uses it.
        const quota = includeUsage && !profile ? await readUsage() : null;
        if (quota) {
          const current = await observe();
          if (!current?.loggedIn || JSON.stringify({email:current.email,orgId:current.orgId ?? null}) !== principal) return null;
          // Quota freshness is independent of the CLI's current principal.
          if (await quota.isCurrent()) metadata.usage = quota.usage;
          metadata.checkedAt = now().toISOString();
          metadata.staleAfter = new Date(+now() + 30_000).toISOString();
        }
        if (capturedGeneration !== generation) return null;
        return bindNativeAccountMetadata(metadata, async () => {
          if (capturedGeneration !== generation) return false;
          const time = +now();
          if (Date.parse(metadata.checkedAt) > time || Date.parse(metadata.staleAfter) <= time) return false;
          const current = await observe();
          if (!current?.loggedIn || JSON.stringify({ email: current.email, orgId: current.orgId ?? null }) !== principal) return false;
          if (profile && current.subscriptionType !== status.subscriptionType) return false;
          // Verification returns this same object to the projector. Remove an
          // invalid allowance before returning identity so stale usage cannot leak.
          if (metadata.usage && quota && !await quota.isCurrent()) delete metadata.usage;
          return capturedGeneration === generation && Date.parse(metadata.staleAfter) > +now();
        }, JSON.stringify({ home: cliHome, principal })) as ClaudeNativeAccountMetadata;
      } catch (error: unknown) {
        console.warn('[provider-settings] Claude account status unavailable:', error instanceof Error ? error.name : 'UnknownError');
        return null;
      }
  };
  const reader: ClaudeNativeAccountMetadataReader = (includeUsage = false) => {
    // Completion only verifies identity; slow/missing quota must not fail sign-in.
    if (includeUsage) {
      if (!pendingUsage) {
        const request = read(true).finally(() => { if (pendingUsage === request) pendingUsage = null; });
        pendingUsage = request;
      }
      return pendingUsage;
    }
    if (!pendingIdentity) {
      const request = read(false).finally(() => { if (pendingIdentity === request) pendingIdentity = null; });
      pendingIdentity = request;
    }
    return pendingIdentity;
  };
  reader.readSignedOut = async () => {
    const capturedGeneration = generation;
    try {
      const status = await observe();
      if (!status || status.loggedIn || capturedGeneration !== generation) return null;
      return bindClaudeNativeSignedOut(cliHome, now, async () => {
        const current = await observe();
        return capturedGeneration === generation && current !== null && !current.loggedIn;
      });
    } catch (error: unknown) {
      console.warn('[provider-settings] Claude sign-out observation unavailable:', error instanceof Error ? error.name : 'UnknownError');
      return null;
    }
  };
  reader.invalidate = () => {
    generation++; pendingIdentity = null; pendingUsage = null;
    // Recreate the default quota observer, dropping its credential-bound cache.
    // Injected readers retain responsibility for their own freshness contract.
    readUsage = input.usageReader ?? createClaudeNativeUsageReader({ homePath: home, now });
  };
  return reader;
}
