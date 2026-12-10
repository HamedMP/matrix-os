import type { CanonicalChatSafeError, CanonicalOwnerScope } from "@matrix-os/contracts";
import {
  CLAUDE_POOL_INSTANCE_PREFIX, type ClaudePoolBinding, type ClaudePoolProfileHandle,
  type ClaudePoolProfileRequest, type ClaudePoolProfileResolver,
} from "../ai-accounts/claude-profile-resolver.js";

/**
 * Per-account Claude launch (ENG-771, same-model Claude -> Claude continuation). A Claude pool
 * instance runs Claude Code with its own verified profile, never the shared login. Only WS-15's
 * private resolver supplies the profile, for the run's trusted admission facts, and the launch
 * rechecks it immediately before spawning. Inert unless explicitly enabled with a resolver.
 */

/** The shared Claude login's instances: entry points for their existing chats, never a per-account profile. */
export const SHARED_CLAUDE_INSTANCES: ReadonlySet<string> = new Set([
  "claude_code_default", "claude_code_matrix_included", "claude_code_owner_profile",
]);

export function requiresClaudePoolProfile(instanceId: string, consumerConfigured: boolean): boolean {
  return instanceId.startsWith(CLAUDE_POOL_INSTANCE_PREFIX) || (consumerConfigured && !SHARED_CLAUDE_INSTANCES.has(instanceId));
}

/** A native Claude session belongs to one instance and profile generation. */
export type ClaudeProfileIdentity = Readonly<{ instanceId: string; generation: number }>;
export type ClaudeProfileEnvironment = Readonly<{ HOME: string; CLAUDE_CONFIG_DIR: string }>;
type Runtime = Readonly<{ ownerId: string; machineId: string; runtimeSlot: string }>;
export type ClaudeProfileRefusalReason = "stale" | "revoked" | "ambiguous" | "not_owner";
type Refusal = { ok: false; reason: ClaudeProfileRefusalReason };

/** Ambient credentials and credential-home overrides a profile launch never inherits. */
const PROFILE_FORBIDDEN_ENV = ["CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_BASE_URL", "NODE_OPTIONS"] as const;
/** Non-credential host settings a profile launch keeps; the launcher adds Matrix's own PATH and home. */
const PROFILE_HOST_ENV = ["PATH", "LANG", "LC_ALL", "TZ", "TMPDIR", "MATRIX_NODE_PREFIX",
  "CLAUDE_CODE_DISABLE_CRON", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] as const;

export const CLAUDE_PROFILE_UNAVAILABLE: CanonicalChatSafeError = {
  code: "provider_unavailable",
  safeMessage: "This Claude account needs attention before it can run. Check it in Agents & providers, then try again.",
  retryable: false,
  recoveryActions: ["select_provider"],
};

/** Typed refusal: never carries a path, account or provider detail. */
export class ClaudeProfileLaunchRefused extends Error {
  constructor(readonly reason: ClaudeProfileRefusalReason) {
    super("Claude profile launch unavailable");
    this.name = "ClaudeProfileLaunchRefused";
  }
}

export interface ClaudeProfileConsumerOptions {
  /** Explicit opt-in. Production passes nothing until WS-15's durable binding and gateway mount land. */
  enabled?: boolean;
  runtime?: Runtime;
  resolver?: Pick<ClaudePoolProfileResolver, "resolve" | "recheck">;
  /** The same server-issued binding read the resolver uses. */
  readBinding?: (instanceId: string) => Promise<ClaudePoolBinding | null>;
  /** The run's admission record: its instance, account and profile generation. */
  readRunAdmission?: (owner: CanonicalOwnerScope, chatId: string, runId: string) =>
    Promise<{ instanceId: string; accountRef: string | null; claudeProfileGeneration: number | null } | null>;
}

export interface ClaudeProfileLaunch {
  readonly identity: ClaudeProfileIdentity;
  /** From the admission recheck; the only source of the child's HOME and CLAUDE_CONFIG_DIR. */
  readonly environment: ClaudeProfileEnvironment;
  /** Recheck right before spawning: the same generation must still prove the same directory. */
  confirm(): Promise<void>;
}

export type ClaudeProfileProof = { ok: true; identity: ClaudeProfileIdentity; environment: ClaudeProfileEnvironment } | Refusal;

export interface ClaudeProfileConsumer {
  readonly runtime: Runtime;
  /** The owner- and computer-fenced binding of a Claude pool instance, or null. */
  binding(instanceId: string): Promise<ClaudePoolBinding | null>;
  /** Resolve and recheck one profile for these exact facts. */
  prove(request: Omit<ClaudePoolProfileRequest, keyof Runtime>): Promise<ClaudeProfileProof>;
  /** Null for a shared-login instance (unchanged legacy launch). Throws `ClaudeProfileLaunchRefused`. */
  admitLaunch(run: { owner: CanonicalOwnerScope; chatId: string; runId: string; instanceId: string }): Promise<ClaudeProfileLaunch | null>;
}

function sameRuntime(binding: ClaudePoolBinding, runtime: Runtime): boolean {
  return binding.ownerId === runtime.ownerId && binding.machineId === runtime.machineId && binding.runtimeSlot === runtime.runtimeSlot;
}

function reportUnavailable(error: unknown): Refusal {
  console.warn("[chat-claude] Claude profile admission unavailable", error instanceof Error ? error.name : "UnknownError");
  return { ok: false, reason: "ambiguous" };
}

/** Null (inert) unless explicitly enabled and given the resolver and both trusted reads. */
export function createClaudeProfileConsumer(options?: ClaudeProfileConsumerOptions): ClaudeProfileConsumer | null {
  if (options?.enabled !== true || !options.resolver || !options.readBinding || !options.readRunAdmission || !options.runtime) return null;
  const { resolver, readBinding, readRunAdmission } = options;
  const runtime: Runtime = Object.freeze({ ...options.runtime });

  async function binding(instanceId: string): Promise<ClaudePoolBinding | null> {
    if (SHARED_CLAUDE_INSTANCES.has(instanceId)) return null;
    const found = await readBinding(instanceId);
    return found && !found.revoked && found.instanceId === instanceId && sameRuntime(found, runtime) ? found : null;
  }

  async function resolveAndRecheck(request: Omit<ClaudePoolProfileRequest, keyof Runtime>):
    Promise<{ ok: true; handle: ClaudePoolProfileHandle; environment: ClaudeProfileEnvironment } | Refusal> {
    try {
      const resolved = await resolver.resolve({ ...runtime, ...request });
      if (!resolved.ok) return resolved;
      const checked = await resolver.recheck(resolved.handle);
      return checked.ok ? { ok: true, handle: resolved.handle, environment: checked.environment } : checked;
    } catch (error: unknown) {
      return reportUnavailable(error);
    }
  }

  return {
    runtime,
    binding,
    async prove(request) {
      const proof = await resolveAndRecheck(request);
      return proof.ok ? { ok: true, identity: { instanceId: request.instanceId, generation: request.generation }, environment: proof.environment } : proof;
    },
    async admitLaunch(run) {
      if (SHARED_CLAUDE_INSTANCES.has(run.instanceId)) return null;
      if (run.owner.type !== "personal" || run.owner.ownerId !== runtime.ownerId) throw new ClaudeProfileLaunchRefused("not_owner");
      let request: Omit<ClaudePoolProfileRequest, keyof Runtime>;
      try {
        const admission = await readRunAdmission(run.owner, run.chatId, run.runId);
        if (!admission?.accountRef || admission.instanceId !== run.instanceId || admission.claudeProfileGeneration === null) {
          throw new ClaudeProfileLaunchRefused("stale");
        }
        // A non-shared Claude instance never falls back to the shared login: no binding, no launch.
        const current = await readBinding(run.instanceId);
        if (!current || current.instanceId !== run.instanceId || current.generation !== admission.claudeProfileGeneration) {
          throw new ClaudeProfileLaunchRefused("stale");
        }
        if (!sameRuntime(current, runtime)) throw new ClaudeProfileLaunchRefused("not_owner");
        if (current.revoked) throw new ClaudeProfileLaunchRefused("revoked");
        request = { instanceId: run.instanceId, accountRef: admission.accountRef, generation: admission.claudeProfileGeneration,
          expectedMemberId: current.memberId };
      } catch (error: unknown) {
        if (error instanceof ClaudeProfileLaunchRefused) throw error;
        throw new ClaudeProfileLaunchRefused(reportUnavailable(error).reason);
      }
      const proof = await resolveAndRecheck(request);
      if (!proof.ok) throw new ClaudeProfileLaunchRefused(proof.reason);
      const { handle, environment } = proof;
      return {
        identity: Object.freeze({ instanceId: request.instanceId, generation: request.generation }),
        environment,
        async confirm() {
          let again: Awaited<ReturnType<typeof resolver.recheck>>;
          try { again = await resolver.recheck(handle); }
          catch (error: unknown) { throw new ClaudeProfileLaunchRefused(reportUnavailable(error).reason); }
          if (!again.ok) throw new ClaudeProfileLaunchRefused(again.reason);
          if (again.environment.HOME !== environment.HOME || again.environment.CLAUDE_CONFIG_DIR !== environment.CLAUDE_CONFIG_DIR) {
            throw new ClaudeProfileLaunchRefused("stale");
          }
        },
      };
    },
  };
}

/** The host settings a profile launch starts from, without any ambient credential. */
export function claudeProfileHostEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(PROFILE_HOST_ENV.flatMap(name => source[name] === undefined ? [] : [[name, source[name]!]]));
}

/** Last step before spawn: the verified profile is the child's only Claude home and credential source. */
export function applyClaudeProfileEnvironment(env: Record<string, string>, profile: ClaudeProfileEnvironment): void {
  for (const name of PROFILE_FORBIDDEN_ENV) delete env[name];
  env.HOME = profile.HOME;
  env.CLAUDE_CONFIG_DIR = profile.CLAUDE_CONFIG_DIR;
}

/** The phase starts only after the pre-spawn recheck; a refusal fails it like any launch error. */
export function confirmBeforeClaudeSpawn<Transport>(profile: Pick<ClaudeProfileLaunch, "confirm">,
  phase: (transport: Transport) => Promise<void>): (transport: Transport) => Promise<void> {
  return async transport => {
    await profile.confirm();
    return phase(transport);
  };
}

export function sameClaudeProfile(left: ClaudeProfileIdentity | undefined, right: ClaudeProfileIdentity | undefined): boolean {
  return left?.instanceId === right?.instanceId && left?.generation === right?.generation;
}
