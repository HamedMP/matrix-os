import { claudePoolMemberEvidence, createClaudeNativeAccountMetadataReader } from "../ai-providers/claude-native-account-metadata.js";
import { verifyNativeAccountMetadata } from "../ai-providers/native-account-metadata-binding.js";
import { inspectClaudePoolProfile, ProfilePathRefused, type ExistingClaudePoolProfile } from "./profile-dirs.js";

type RuntimeIdentity = Readonly<{ ownerId: string; machineId: string; runtimeSlot: string }>;
export const CLAUDE_POOL_INSTANCE_PREFIX = "claude_code_pool_";
export type ClaudePoolProfileRequest = RuntimeIdentity & Readonly<{
  instanceId: string;
  accountRef: string;
  generation: number;
  expectedMemberId?: string;
}>;
export type ClaudePoolBinding = RuntimeIdentity & {
  instanceId: string;
  accountRef: string;
  generation: number;
  memberId: string;
  kind: "team_seat" | "personal_subscription";
  principalFingerprint: string;
  revoked: boolean;
};

const admittedHandle = Symbol("admittedClaudePoolProfile");
export type ClaudePoolProfileHandle = Readonly<{
  [admittedHandle]: true;
  instanceId: string;
  generation: number;
}>;
type Refusal = { ok: false; reason: "stale" | "revoked" | "ambiguous" | "not_owner" };
type BindingResult = { ok: true; binding: ClaudePoolBinding } | Refusal;
type ProfileResult = { ok: true; profile: ExistingClaudePoolProfile; binding: ClaudePoolBinding } | Refusal;
type ReaderOptions = Omit<Parameters<typeof createClaudeNativeAccountMetadataReader>[0], "isolatedProfile" | "usageReader">;
type SavedHandle = { request: ClaudePoolProfileRequest; profile: ExistingClaudePoolProfile; binding: ClaudePoolBinding };

function sameRuntime(left: RuntimeIdentity, right: RuntimeIdentity): boolean {
  return left.ownerId === right.ownerId && left.machineId === right.machineId && left.runtimeSlot === right.runtimeSlot;
}

function sameMember(left: ClaudePoolBinding, right: ClaudePoolBinding): boolean {
  return left.memberId === right.memberId && left.kind === right.kind && left.principalFingerprint === right.principalFingerprint;
}

/**
 * Private Chat launch proof. The repository read must verify the live pool
 * membership and enforce unique account/instance/native-principal bindings.
 * The launch adapter should discard a recheck failure and stop a stale retained process.
 */
export function createClaudePoolProfileResolver(options: ReaderOptions & {
  runtime: RuntimeIdentity;
  readBinding(instanceId: string): Promise<ClaudePoolBinding | null>;
}) {
  const runtime = Object.freeze({ ...options.runtime });
  const handles = new WeakMap<ClaudePoolProfileHandle, SavedHandle>();

  async function findBinding(request: ClaudePoolProfileRequest): Promise<BindingResult> {
    if (!sameRuntime(runtime, request)) return { ok: false, reason: "not_owner" };
    const binding = await options.readBinding(request.instanceId);
    if (!binding) return { ok: false, reason: "stale" };
    if (!sameRuntime(binding, runtime)) return { ok: false, reason: "not_owner" };
    if (binding.revoked) return { ok: false, reason: "revoked" };
    if (binding.instanceId !== request.instanceId || binding.accountRef !== request.accountRef
      || binding.generation !== request.generation
      || (request.expectedMemberId !== undefined && request.expectedMemberId !== binding.memberId)) {
      return { ok: false, reason: "stale" };
    }
    return { ok: true, binding: { ...binding } };
  }

  async function proveProfile(request: ClaudePoolProfileRequest, previous?: SavedHandle): Promise<ProfileResult> {
    try {
      const current = await findBinding(request);
      if (!current.ok) return current;
      const { binding } = current;
      if (previous && !sameMember(binding, previous.binding)) return { ok: false, reason: "stale" };
      const profile = previous?.profile ?? await inspectClaudePoolProfile(options.cwd, binding.memberId);
      if (!profile) return { ok: false, reason: "revoked" };
      await profile.assertCurrent();
      const reader = createClaudeNativeAccountMetadataReader({ ...options, isolatedProfile: profile });
      const evidence = claudePoolMemberEvidence(await verifyNativeAccountMetadata(await reader()));
      if (!evidence || evidence.kind !== binding.kind || evidence.principalFingerprint !== binding.principalFingerprint) {
        return { ok: false, reason: "ambiguous" };
      }
      const latest = await findBinding(request);
      if (!latest.ok) return latest;
      if (!sameMember(latest.binding, binding)) return { ok: false, reason: "stale" };
      await profile.assertCurrent();
      return { ok: true, profile, binding };
    } catch (error: unknown) {
      if (error instanceof ProfilePathRefused || (error instanceof Error && "code" in error && error.code === "ENOENT")) {
        return { ok: false, reason: "stale" };
      }
      console.warn("[ai-accounts] Claude launch profile unavailable:", error instanceof Error ? error.name : "UnknownError");
      return { ok: false, reason: "ambiguous" };
    }
  }

  return {
    async resolve(request: ClaudePoolProfileRequest): Promise<{ ok: true; handle: ClaudePoolProfileHandle } | Refusal> {
      const captured = Object.freeze({ ...request });
      const proof = await proveProfile(captured);
      if (!proof.ok) return proof;
      const handle: ClaudePoolProfileHandle = Object.freeze({
        [admittedHandle]: true as const, instanceId: captured.instanceId, generation: captured.generation,
      });
      handles.set(handle, { request: captured, profile: proof.profile, binding: proof.binding });
      return { ok: true, handle };
    },
    async recheck(handle: ClaudePoolProfileHandle): Promise<
      { ok: true; environment: Readonly<{ HOME: string; CLAUDE_CONFIG_DIR: string }> } | Refusal
    > {
      const saved = handles.get(handle);
      if (!saved) return { ok: false, reason: "not_owner" };
      const proof = await proveProfile(saved.request, saved);
      if (!proof.ok) return proof;
      return { ok: true, environment: Object.freeze({ HOME: proof.profile.directory, CLAUDE_CONFIG_DIR: proof.profile.directory }) };
    },
  };
}

export type ClaudePoolProfileResolver = ReturnType<typeof createClaudePoolProfileResolver>;
