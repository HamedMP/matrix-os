import { useCallback, useLayoutEffect, useRef, useState, type SetStateAction } from "react";
import { mergeTrySuggestion, type TrySuggestionDraft } from "@matrix-os/contracts";
import { useCloseAgentsOnDraftRequest } from "@matrix-os/ui";
import { useRetainedComposerDrafts, MAX_COMPOSER_DRAFTS, type ComposerDraft, type ComposerDrafts } from "./retained-composer-drafts";
import { useConnection } from "../../stores/connection";
import { desktopProviderIdentityKey } from "../../lib/provider-settings-identity";
import type { ComposerReferenceToken } from "./composer-reference-tokens";

export function desktopComposerDraftIdentity(state: Parameters<typeof desktopProviderIdentityKey>[0] & { userId: string | null }): string {
  return `${desktopProviderIdentityKey(state)}|${state.userId ?? "none"}`;
}
const EMPTY_DRAFTS: ComposerDrafts = {};
const EMPTY_REFERENCE_TOKENS: ComposerReferenceToken[] = [];

function newChatDraftScope(projectId: string | null): string {
  return `new:${projectId ?? "global"}`;
}

function rememberDraft(
  drafts: Record<string, ComposerDraft>,
  scope: string,
  patch: Partial<ComposerDraft>,
  fallbackProjectId: string | null,
  revision: number,
): Record<string, ComposerDraft> {
  const next = { ...drafts };
  delete next[scope];
  next[scope] = {
    requestIdentity: 0,
    text: "",
    referenceTokens: [],
    projectId: fallbackProjectId,
    ...drafts[scope],
    ...patch,
    revision,
  };
  const scopes = Object.keys(next);
  if (scopes.length > MAX_COMPOSER_DRAFTS) delete next[scopes[0]!];
  return next;
}

// The last seeded draft, to tell an untouched suggestion from the owner's own words.
let lastSeededDraft: TrySuggestionDraft | null = null;

/**
 * Puts a ready prompt in a new Chat's composer without sending it. The owner's own unsent text
 * stays, with the prompt below it; an earlier suggestion they have not touched is swapped.
 */
export function seedNewChatDraft(text: string): void {
  const identity = desktopComposerDraftIdentity(useConnection.getState());
  const scope = newChatDraftScope(null);
  const retained = useRetainedComposerDrafts.getState();
  const existing = retained.identity === identity ? retained.drafts[scope] : undefined;
  lastSeededDraft = mergeTrySuggestion(existing?.text ?? "", lastSeededDraft, text);
  const next = lastSeededDraft.text;
  retained.update(identity, (current, revision) => rememberDraft(current, scope, {
    // The owner's references and chosen project stay with their draft.
    text: next, referenceTokens: current[scope]?.referenceTokens ?? [], projectId: current[scope]?.projectId ?? null, requestIdentity: revision,
  }, null, revision));
}

/**
 * Hands the owner's own message (the Matrix agent overlay) to a new Chat's composer without
 * sending it: appended below any unsent text, never treated as a swappable suggestion.
 */
export function handOffNewChatDraft(text: string): void {
  const incoming = text.trim();
  if (!incoming) return;
  const identity = desktopComposerDraftIdentity(useConnection.getState());
  const scope = newChatDraftScope(null);
  // A later suggestion must not mistake this text for one of its own.
  lastSeededDraft = null;
  useRetainedComposerDrafts.getState().update(identity, (current, revision) => {
    const existing = current[scope]?.text.trim() ?? "";
    return rememberDraft(current, scope, {
      text: existing ? `${existing}\n\n${incoming}` : incoming,
      referenceTokens: current[scope]?.referenceTokens ?? [], projectId: current[scope]?.projectId ?? null, requestIdentity: revision,
    }, null, revision);
  });
}

export function useChatComposerDrafts({
  clientIdentity,
  retentionIdentity,
  chatId,
  projectId,
  conversation,
}: {
  clientIdentity: unknown;
  retentionIdentity?: string;
  chatId: string | null | undefined;
  projectId: string | null;
  conversation: boolean;
}) {
  const scope = conversation && chatId ? `chat:${chatId}` : newChatDraftScope(projectId);
  const [localCache, setLocalCache] = useState<{ clientIdentity: unknown; drafts: ComposerDrafts }>({ clientIdentity, drafts: {} });
  const localDrafts = localCache.clientIdentity === clientIdentity ? localCache.drafts : EMPTY_DRAFTS;
  const liveIdentity = useConnection(desktopComposerDraftIdentity);
  const retained = useRetainedComposerDrafts();
  const retentionValid = retentionIdentity !== undefined && retentionIdentity === liveIdentity;
  const drafts = retentionIdentity === undefined ? localDrafts
    : retentionValid && retained.identity === retentionIdentity ? retained.drafts : EMPTY_DRAFTS;
  const localSequence = useRef(0);
  const setDrafts = useCallback((update: ComposerDrafts | ((drafts: ComposerDrafts, revision: number) => ComposerDrafts)) => {
    if (retentionIdentity === undefined) {
      setLocalCache(current => {
        const drafts = current.clientIdentity === clientIdentity ? current.drafts : EMPTY_DRAFTS;
        return { clientIdentity, drafts: typeof update === "function" ? update(drafts, ++localSequence.current) : update };
      });
      return;
    }
    if (retentionIdentity !== desktopComposerDraftIdentity(useConnection.getState())) return;
    useRetainedComposerDrafts.getState().update(retentionIdentity, (current, revision) => typeof update === "function" ? update(current, revision) : update);
  }, [clientIdentity, retentionIdentity]);
  useLayoutEffect(() => {
    if (retentionValid) useRetainedComposerDrafts.getState().activate(retentionIdentity);
  }, [retentionIdentity, retentionValid]);
  const draftsRef = useRef(drafts);
  useLayoutEffect(() => { draftsRef.current = drafts; }, [drafts]);
  const draft = drafts[scope];
  // A newly requested draft (Getting started's Try, Create app, New chat) closes Agents so its composer shows.
  useCloseAgentsOnDraftRequest(draft?.requestIdentity);

  const updateScope = useCallback((targetScope: string, patch: Partial<ComposerDraft>) => {
    setDrafts((current, revision) => rememberDraft(current, targetScope, patch, projectId, revision));
  }, [projectId, setDrafts]);
  const updateCurrent = useCallback((patch: Partial<ComposerDraft>) => {
    updateScope(scope, patch);
  }, [scope, updateScope]);

  return {
    seedChatDraft: (targetChatId: string, text: string, replace?: { text: string; revision: number }) => {
      if (retentionIdentity !== undefined && retentionIdentity !== desktopComposerDraftIdentity(useConnection.getState())) return false;
      const target = `chat:${targetChatId}`;
      const saved = retentionIdentity === undefined ? draftsRef.current[target]
        : useRetainedComposerDrafts.getState().drafts[target];
      const canSeed = (existing: ComposerDraft | undefined) => replace
        ? existing?.text === replace.text && existing.revision === replace.revision && !existing.referenceTokens.length
        : !existing || (!existing.text.trim() && !existing.referenceTokens.length);
      if (!canSeed(saved)) return false;
      setDrafts((current, revision) => {
        return canSeed(current[target])
          ? rememberDraft(current, target, { text, referenceTokens: [] }, null, revision) : current;
      });
      return true;
    },
    requestIdentity: draft?.requestIdentity ?? 0,
    revision: draft?.revision ?? 0,
    updateIfUnchanged: useCallback((revision: number, patch: Pick<ComposerDraft, "text" | "referenceTokens">) => {
      setDrafts((current, nextRevision) => (current[scope]?.revision ?? 0) === revision
        ? rememberDraft(current, scope, patch, projectId, nextRevision) : current);
    }, [projectId, scope, setDrafts]),
    /**
     * Puts a sent draft back at its original revision after the send was not
     * admitted, so a retry is the same request; a draft written since stays.
     */
    restoreIfEmpty: useCallback((revision: number, sent: Pick<ComposerDraft, "text" | "referenceTokens">) => {
      if (!sent.text.trim() && !sent.referenceTokens.length) return;
      setDrafts((current, nextRevision) => {
        const existing = current[scope];
        if (existing && (existing.text.trim() || existing.referenceTokens.length)) return current;
        const next = rememberDraft(current, scope, sent, projectId, nextRevision);
        next[scope] = { ...next[scope]!, revision };
        return next;
      });
    }, [projectId, scope, setDrafts]),
    text: draft?.text ?? "",
    referenceTokens: draft?.referenceTokens ?? EMPTY_REFERENCE_TOKENS,
    draftProjectId: draft ? draft.projectId : projectId,
    setText: useCallback((nextText: SetStateAction<string>) => {
      setDrafts((current, revision) => {
        const currentText = current[scope]?.text ?? "";
        const text = typeof nextText === "function" ? nextText(currentText) : nextText;
        if (text === currentText) return current;
        return rememberDraft(current, scope, { text }, projectId, revision);
      });
    }, [projectId, scope, setDrafts]),
    setReferenceTokens: useCallback((referenceTokens: ComposerReferenceToken[]) => {
      setDrafts((current, revision) => {
        const currentTokens = current[scope]?.referenceTokens ?? EMPTY_REFERENCE_TOKENS;
        // Cursor-only Lexical updates report unchanged text and token objects.
        // They must not invalidate an admission whose payload has not changed.
        if (currentTokens.length === referenceTokens.length
          && currentTokens.every((token, index) => token === referenceTokens[index])) return current;
        return rememberDraft(current, scope, { referenceTokens }, projectId, revision);
      });
    }, [projectId, scope, setDrafts]),
    setDraftProjectId: useCallback((nextProjectId: string | null) => (
      updateCurrent({ projectId: nextProjectId })
    ), [updateCurrent]),
    prepareNewChatDraft: useCallback((patch: Partial<ComposerDraft> = {}) => {
      const target = newChatDraftScope(projectId);
      setDrafts((current, revision) => rememberDraft(current, target, {
        projectId, text: "", referenceTokens: [], ...patch,
        requestIdentity: revision,
      }, projectId, revision));
    }, [projectId, setDrafts]),
    removeChatDraft: useCallback((removedChatId: string) => {
      setDrafts((current) => {
        const next = { ...current };
        delete next[`chat:${removedChatId}`];
        return next;
      });
    }, [setDrafts]),
  };
}
