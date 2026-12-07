import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod/v4";
import { readOwnerAnthropicKey } from "../ai-providers/owner-anthropic-key.js";
import type { CanonicalChatApprovalDecision } from "@matrix-os/contracts";
import type { GoogleInferenceIdentity } from "../google-data/runtime/inference-policy.js";
import type { ChatRunRouteRegistry } from "../google-data/runtime/chat-run-routes.js";
import { createChatGmailConsentPrompter } from "./chat-gmail-consent.js";
import type { CanonicalProviderRunEvent, CanonicalProviderRunInput } from "./provider-adapter.js";
import type { GoogleProcessingClaim } from "../google-data/runtime/envelope.js";
import { isPinnedClaudeModel } from "./claude-model-catalog.js";
import { CLAUDE_CODE_HARNESS_ID, claudeCodeHarnessRevision, isNativeClaudeCodeVersion } from "./claude-code-version.js";

export const CLAUDE_GMAIL_HARNESS_ID = CLAUDE_CODE_HARNESS_ID;
const ENDPOINT = "https://api.anthropic.com/v1/messages?beta=true";
const MAX_PROFILE_BYTES = 1024 * 1024;
const Model = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/);

export interface ClaudeGmailRoute {
  accessSourceId: "owner_anthropic_key" | "owner_claude_profile";
  identity: GoogleInferenceIdentity;
  routeLabel: string;
}

async function claudeAccountUuid(homePath: string): Promise<string | null> {
  const file = await open(join(homePath, ".claude.json"), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await file.stat();
    if (!metadata.isFile() || metadata.size > MAX_PROFILE_BYTES) return null;
    const buffer = Buffer.alloc(MAX_PROFILE_BYTES + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_PROFILE_BYTES) return null;
    const value = (JSON.parse(buffer.subarray(0, bytesRead).toString("utf8")) as { oauthAccount?: { accountUuid?: unknown } }).oauthAccount?.accountUuid;
    return z.uuid().safeParse(value).success ? (value as string).toLowerCase() : null;
  } finally { await file.close(); }
}

/** Observe the attested Gmail route of a qualified Claude Code chat launch. Facts come from
 * the launch environment, the probed CLI build and owner credential stores, never from the
 * model. The identity records the observed build (`claude-code-<version>`); a reviewed profile
 * covers later builds of its family (see claude-code-version.ts). An unknown endpoint,
 * unqualified CLI, ambiguous credential or unpinned model yields no route, which
 * the Gmail gate reports as not eligible. A subscription binds the stable account UUID,
 * never its rotating token. */
export async function observeClaudeGmailRoute(input: { homePath: string; env: Record<string, string | undefined>;
  modelId: string | undefined; harnessVersion: string | undefined }): Promise<ClaudeGmailRoute | null> {
  try {
    const model = Model.safeParse(input.modelId);
    // Transcripts must live where purge looks: the owner home's default Claude directory.
    if (!isNativeClaudeCodeVersion(input.harnessVersion) || !model.success || input.env.ANTHROPIC_BASE_URL || input.env.ANTHROPIC_AUTH_TOKEN || input.env.CLAUDE_CONFIG_DIR
      || (input.env.HOME !== undefined && resolve(input.env.HOME) !== resolve(input.homePath))) return null;
    const base = { endpoint: ENDPOINT, api: "anthropic-messages" as const, modelId: model.data,
      harnessVersion: claudeCodeHarnessRevision(input.harnessVersion), harnessId: CLAUDE_GMAIL_HARNESS_ID };
    const apiKey = input.env.ANTHROPIC_API_KEY;
    if (apiKey) {
      const owner = await readOwnerAnthropicKey(input.homePath);
      if (owner.key !== apiKey || !owner.credentialGeneration || !z.uuid().safeParse(owner.credentialGeneration).success) return null;
      return { accessSourceId: "owner_anthropic_key", routeLabel: `Claude Code (${model.data}) · your Anthropic API key`,
        identity: { ...base, credential: { kind: "api_key", fingerprint: createHash("sha256").update(apiKey).digest("hex"), generation: owner.credentialGeneration } } };
    }
    const account = await claudeAccountUuid(input.homePath);
    if (!account) return null;
    return { accessSourceId: "owner_claude_profile", routeLabel: `Claude Code (${model.data}) · Claude subscription`,
      identity: { ...base, credential: { kind: "subscription", fingerprint: createHash("sha256").update(account).digest("hex"), generation: account } } };
  } catch (error: unknown) {
    console.warn("[chat-claude] Gmail route observation unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

export interface ClaudeGmailContinuation {
  continuationState(ownerId: string, chatId: string, signal: AbortSignal): Promise<"ordinary" | "gmail" | "unavailable">;
  /** Re-authorizes saved sources without a prompt and registers the chat's transcripts before launch. */
  admitContinuation(input: { ownerId: string; runId: string; signal: AbortSignal }): Promise<GoogleProcessingClaim[]>;
  recordSession(input: { ownerId: string; chatId: string; sessionId: string }): Promise<void>;
}
/** Shown when a later turn would send saved Gmail data to a route that is not approved for it. */
export const GMAIL_CONTINUATION_DENIED = { code: "capability_mismatch" as const, retryable: false, recoveryActions: ["start_new_chat" as const],
  safeMessage: "This chat contains Gmail data, and the selected AI route isn't approved for it. Choose the exact model approved for Gmail, or start a new chat." };

/** Per-run wiring for the shared Gmail gate. Ordinary chats register on the CLI init line with
 * the exact reported model (selections may be moving aliases). A chat that already holds Gmail
 * data registers before launch with a pinned model and must be re-authorized without a prompt;
 * any later different model ends the run. */
export function createClaudeGmailRunRoute(options: {
  routes?: Pick<ChatRunRouteRegistry, "register">; homePath: string; eligible: boolean;
  continuation?: ClaudeGmailContinuation;
  input: Pick<CanonicalProviderRunInput, "owner" | "chatId" | "runId" | "selection">;
  emit(event: CanonicalProviderRunEvent): void; lifetime: AbortSignal;
  /** Ends the run when Gmail-bearing context would reach an unattested model or unregistered transcript. */
  onViolation(): void;
}) {
  let env: Record<string, string | undefined> | undefined;
  // The build the native child actually runs: its init line, or for a continuation the retained
  // child's recorded build. A retained child can outlive an in-place CLI upgrade, so the
  // executable probe only qualifies the launch; it never names the running build.
  let harnessVersion: string | undefined; let versionMismatch = false;
  let model: string | undefined; let changed = false; let sessionId: string | undefined;
  let continuing: GoogleProcessingClaim[] | undefined;
  let consent: ReturnType<typeof createChatGmailConsentPrompter> | undefined;
  let unregister: (() => void) | undefined; let closed = false;
  const personal = options.input.owner.type === "personal";
  function capture(launchEnv: Record<string, string | undefined>) {
    // Only the facts identity needs; the credential stays in this run's memory.
    return { HOME: launchEnv.HOME, ANTHROPIC_API_KEY: launchEnv.ANTHROPIC_API_KEY, CLAUDE_CONFIG_DIR: launchEnv.CLAUDE_CONFIG_DIR,
      ANTHROPIC_BASE_URL: launchEnv.ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN: launchEnv.ANTHROPIC_AUTH_TOKEN };
  }
  async function register(observedModel: string, launchEnv: Record<string, string | undefined>): Promise<boolean> {
    const route = await observeClaudeGmailRoute({ homePath: options.homePath, env: launchEnv, modelId: observedModel, harnessVersion });
    if (!route || versionMismatch || closed || options.lifetime.aborted || !options.routes) return false;
    consent = createChatGmailConsentPrompter({ routeLabel: route.routeLabel, emit: options.emit });
    unregister = options.routes.register({ ownerId: options.input.owner.ownerId, chatId: options.input.chatId, runId: options.input.runId,
      instanceId: options.input.selection.instanceId, accessSourceId: route.accessSourceId, identity: route.identity,
      routeLabel: route.routeLabel, requestConsent: consent.requestConsent,
      beforeRelease: async () => {
        if (!options.continuation || !sessionId) throw new Error("Transcript session unavailable");
        await options.continuation.recordSession({ ownerId: options.input.owner.ownerId, chatId: options.input.chatId, sessionId });
      },
      reattest: async () => changed || versionMismatch ? null : route.identity }, options.lifetime);
    return true;
  }
  // Once a route is registered, Gmail data may reach this run; a later model change ends it.
  function violation() { changed = true; if (unregister || continuing) options.onViolation(); }
  // An unqualified or changed build never registers, and ends a run that may hold Gmail data.
  function versionChanged() { versionMismatch = true; env = undefined; if (unregister || continuing) options.onViolation(); }
  return {
    /** Before launch. `denied` means the chat holds Gmail data this route may not receive.
     * `probeVersion` names the build the turn will run (a retained child's, else the executable's);
     * it runs only for a Gmail-bearing chat. */
    async admitContinuation(launchEnv: Record<string, string | undefined>,
      resume: { sessionId?: string; canonicalHistoryRequired?: true } | undefined,
      probeVersion: () => Promise<string | undefined>): Promise<"allowed" | "denied"> {
      if (!options.continuation || !personal) return "allowed";
      try {
        const state = await options.continuation.continuationState(options.input.owner.ownerId, options.input.chatId, options.lifetime);
        if (state === "ordinary") return "allowed";
        const pinned = options.input.selection.model;
        // Saved Gmail data may only continue in the already-recorded native session: a fresh session
        // or a canonical-history replay would create a transcript before it could be recorded.
        const resumed = z.uuid().safeParse(resume?.sessionId);
        if (state !== "gmail" || !resumed.success || resume?.canonicalHistoryRequired || !isPinnedClaudeModel(pinned)) return "denied";
        const version = await probeVersion();
        if (!isNativeClaudeCodeVersion(version)) return "denied";
        harnessVersion = version;
        if (!await register(pinned, capture(launchEnv))) return "denied";
        model = pinned;
        continuing = await options.continuation.admitContinuation({ ownerId: options.input.owner.ownerId, runId: options.input.runId, signal: options.lifetime });
        sessionId = resumed.data.toLowerCase();
        await options.continuation.recordSession({ ownerId: options.input.owner.ownerId, chatId: options.input.chatId, sessionId });
        return "allowed";
      } catch (error: unknown) {
        console.warn("[chat-claude] Gmail continuation denied", error instanceof Error ? error.name : "UnknownError");
        return "denied";
      }
    },
    /** Called once the native protocol probe qualifies the executable, with the exact launch environment. */
    prepare(launchEnv: Record<string, string | undefined>, probedVersion: string) {
      if (!isNativeClaudeCodeVersion(probedVersion)) return;
      if (options.routes && options.eligible && personal && !closed && !unregister && !versionMismatch) env = capture(launchEnv);
    },
    /** The init line names the running build. It must be qualified, and must not change within a run. */
    observeHarnessVersion(value: string) {
      if (versionMismatch) return;
      if (harnessVersion === undefined && isNativeClaudeCodeVersion(value)) harnessVersion = value;
      else if (value !== harnessVersion) versionChanged();
    },
    /** Tracks the native session. A continuing chat must stay in its recorded session; any other ends the run. */
    observeSession(value: string) {
      if (!z.uuid().safeParse(value).success || !personal) return;
      const next = value.toLowerCase();
      if (continuing) { if (next !== sessionId) violation(); return; }
      sessionId = next;
    },
    observeModel(value: string) {
      if (model === undefined) {
        model = value;
        if (env) void register(value, env).catch((error: unknown) => {
          console.warn("[chat-claude] Gmail route registration unavailable", error instanceof Error ? error.name : "UnknownError");
        });
      } else if (value !== model) violation();
    },
    get continuing() { return continuing !== undefined; },
    has: (id: string) => consent?.has(id) ?? false,
    submit(id: string, decision: CanonicalChatApprovalDecision, provenance?: { platformApprovalProof?: string; actionDigest?: string }) {
      if (!consent) return Promise.reject(new Error("Approval unavailable"));
      return consent.submit(id, decision, provenance);
    },
    close() { closed = true; consent?.close(); unregister?.(); unregister = undefined; },
  };
}
