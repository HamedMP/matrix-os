import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { readOwnerAnthropicKey } from "../ai-providers/owner-anthropic-key.js";
import type { CanonicalChatApprovalDecision } from "@matrix-os/contracts";
import type { GoogleInferenceIdentity } from "../google-data/runtime/inference-policy.js";
import type { ChatRunRouteRegistry } from "../google-data/runtime/chat-run-routes.js";
import { createChatGmailConsentPrompter } from "./chat-gmail-consent.js";
import type { CanonicalProviderRunEvent, CanonicalProviderRunInput } from "./provider-adapter.js";

export const CLAUDE_GMAIL_HARNESS_ID = "claude-code-cli";
/** The only Claude Code build the native protocol qualifies; a profile reviews this exact revision. */
export const CLAUDE_GMAIL_HARNESS_REVISION = "claude-code-2.1.317";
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
 * the launch environment and owner credential stores, never from the model. An unknown
 * endpoint, unqualified CLI, ambiguous credential or unpinned model yields no route, which
 * the Gmail gate reports as not eligible. A subscription binds the stable account UUID,
 * never its rotating token. */
export async function observeClaudeGmailRoute(input: { homePath: string; env: Record<string, string | undefined>;
  modelId: string | undefined; qualified: boolean }): Promise<ClaudeGmailRoute | null> {
  try {
    const model = Model.safeParse(input.modelId);
    if (!input.qualified || !model.success || input.env.ANTHROPIC_BASE_URL || input.env.ANTHROPIC_AUTH_TOKEN) return null;
    const base = { endpoint: ENDPOINT, api: "anthropic-messages" as const, modelId: model.data,
      harnessVersion: CLAUDE_GMAIL_HARNESS_REVISION, harnessId: CLAUDE_GMAIL_HARNESS_ID };
    const apiKey = input.env.ANTHROPIC_API_KEY;
    if (apiKey) {
      const owner = await readOwnerAnthropicKey(input.homePath);
      if (owner.key !== apiKey || !owner.credentialGeneration || !z.uuid().safeParse(owner.credentialGeneration).success) return null;
      return { accessSourceId: "owner_anthropic_key", routeLabel: `Claude Code (${model.data}) · your Anthropic API key`,
        identity: { ...base, credential: { kind: "api_key", fingerprint: createHash("sha256").update(apiKey).digest("hex"), generation: owner.credentialGeneration } } };
    }
    const account = await claudeAccountUuid(input.env.HOME ?? input.homePath);
    if (!account) return null;
    return { accessSourceId: "owner_claude_profile", routeLabel: `Claude Code (${model.data}) · Claude subscription`,
      identity: { ...base, credential: { kind: "subscription", fingerprint: createHash("sha256").update(account).digest("hex"), generation: account } } };
  } catch (error: unknown) {
    console.warn("[chat-claude] Gmail route observation unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** Per-run wiring for the shared Gmail gate. The route registers on the CLI's init line with the
 * exact model it reports (selections may be moving aliases); any later different model denies. */
export function createClaudeGmailRunRoute(options: {
  routes?: Pick<ChatRunRouteRegistry, "register">; homePath: string; eligible: boolean;
  input: Pick<CanonicalProviderRunInput, "owner" | "chatId" | "runId" | "selection">;
  emit(event: CanonicalProviderRunEvent): void; lifetime: AbortSignal;
}) {
  let env: Record<string, string | undefined> | undefined;
  let model: string | undefined; let changed = false; let sessionId: string | undefined;
  let consent: ReturnType<typeof createChatGmailConsentPrompter> | undefined;
  let unregister: (() => void) | undefined; let closed = false;
  async function register(observedModel: string) {
    const route = await observeClaudeGmailRoute({ homePath: options.homePath, env: env!, modelId: observedModel, qualified: true });
    if (!route || closed || options.lifetime.aborted) return;
    consent = createChatGmailConsentPrompter({ routeLabel: route.routeLabel, emit: options.emit });
    unregister = options.routes!.register({ ownerId: options.input.owner.ownerId, chatId: options.input.chatId, runId: options.input.runId,
      instanceId: options.input.selection.instanceId, accessSourceId: route.accessSourceId, identity: route.identity,
      routeLabel: route.routeLabel, requestConsent: consent.requestConsent, transcriptSessionId: () => sessionId,
      reattest: async () => changed ? null : route.identity }, options.lifetime);
  }
  return {
    /** Called once the native protocol is qualified, with the exact launch environment. */
    prepare(launchEnv: Record<string, string | undefined>) {
      // Only the facts identity needs; the credential stays in this run's memory.
      if (options.routes && options.eligible && options.input.owner.type === "personal" && !closed) {
        env = { HOME: launchEnv.HOME, ANTHROPIC_API_KEY: launchEnv.ANTHROPIC_API_KEY,
          ANTHROPIC_BASE_URL: launchEnv.ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN: launchEnv.ANTHROPIC_AUTH_TOKEN };
      }
    },
    /** The native session that receives tool results; its transcript is registered before Gmail data is released. */
    observeSession(value: string) { if (z.uuid().safeParse(value).success) sessionId = value.toLowerCase(); },
    observeModel(value: string) {
      if (model === undefined) {
        model = value;
        if (env) void register(value).catch((error: unknown) => {
          console.warn("[chat-claude] Gmail route registration unavailable", error instanceof Error ? error.name : "UnknownError");
        });
      } else if (value !== model) changed = true;
    },
    has: (id: string) => consent?.has(id) ?? false,
    submit(id: string, decision: CanonicalChatApprovalDecision, provenance?: { platformApprovalProof?: string; actionDigest?: string }) {
      if (!consent) return Promise.reject(new Error("Approval unavailable"));
      return consent.submit(id, decision, provenance);
    },
    close() { closed = true; consent?.close(); unregister?.(); unregister = undefined; },
  };
}
