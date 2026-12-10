import {chatResourceKey} from "@matrix-os/ui";
import type {
  CanonicalChatInvocation,
  CanonicalChatResourceReference,
} from "@matrix-os/contracts";

export type ComposerReferenceToken =
  | {
      type: "invocation";
      invocation: CanonicalChatInvocation;
      label: string;
    }
  | {
      type: "resource";
      resource: CanonicalChatResourceReference;
    };

export interface SharedChatComposerSubmission {
  text: string;
  agentPrompt: string;
  projectSkill?: { projectId: string; isCurrent(): boolean; onAccepted(): void };
  invocations: CanonicalChatInvocation[];
  resources: CanonicalChatResourceReference[];
  /** WS-5 Approve plan: this turn runs in Act mode even before the selection state catches up. */
  interactionMode?: string;
  /** WS-5 A3: the message this turn replies to; the gateway quotes it. */
  replyToMessageId?: string;
  /** Figma 5.12 Steer now: queue behind the active run, then move the queued turn into it (same-run steering only). */
  steerActiveRun?: boolean;
}

export function composerReferenceTokenKey(token: ComposerReferenceToken): string {
  return token.type === "invocation"
    ? `invocation:${token.invocation.kind}:${token.invocation.descriptorId}`
    : `resource:${chatResourceKey(token.resource)}`;
}

export function addComposerReferenceToken(
  tokens: ComposerReferenceToken[],
  token: ComposerReferenceToken,
): ComposerReferenceToken[] {
  const key = composerReferenceTokenKey(token);
  return tokens.some((candidate) => composerReferenceTokenKey(candidate) === key)
    ? tokens
    : [...tokens, token];
}

function escapeMarkdownLabel(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
}

function encodeMarkdownDestination(value: string): string {
  return value
    .replaceAll("%", "%25")
    .replaceAll(" ", "%20")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll("?", "%3F")
    .replaceAll("\\", "%5C");
}

export function serializeComposerReferenceToken(token: ComposerReferenceToken): string {
  if (token.type === "invocation") return token.invocation.invocation;
  // Opaque renderer ids are safe token identities, not useful execution
  // context. Preserve the bounded relative path in the prompt destination so
  // legacy agents can resolve the selected resource without seeing a fake id.
  const destination = /^(?:file|folder)_[a-f0-9]{16}$/.test(token.resource.id)
    ? token.resource.label
    : token.resource.id;
  return `[${escapeMarkdownLabel(token.resource.label)}](${encodeMarkdownDestination(destination)})`;
}

export function buildSharedChatComposerSubmission(
  value: string,
  tokens: ComposerReferenceToken[],
): SharedChatComposerSubmission {
  const text = value.trim();
  const invocations = tokens.flatMap((token) => (
    token.type === "invocation" ? [token.invocation] : []
  ));
  const resources = tokens.flatMap((token) => (
    token.type === "resource" ? [token.resource] : []
  ));
  return {
    text,
    agentPrompt: text,
    invocations,
    resources,
  };
}
