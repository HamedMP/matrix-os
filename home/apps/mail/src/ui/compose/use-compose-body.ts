import { useCallback, useEffect, useRef, useState } from "react";
import type { RedlineChange } from "../../../../_shared/office-engine/redline/index";
import { ComposeBody, type EditAuthor } from "../../compose/compose-body";
import { peekBody, remember } from "../../compose/sessions";
import type { DraftState, MailStore } from "../../model";

/** Undo snapshots kept per composer. */
export const MAX_UNDO = 50;
/** Edits closer together than this share one undo step. */
const UNDO_COALESCE_MS = 1_000;

export interface ComposeBodyApi {
  /** What the editor shows (engine markup or clean HTML). */
  markup: string;
  /** Changes when the editor must re-apply `markup` to the DOM. */
  renderKey: number;
  changes: RedlineChange[];
  suggesting: boolean;
  finalText: string;
  /** The owner typed; `finalHtml` is the editor content without deletions. */
  onUserInput(finalHtml: string): void;
  accept(ids: readonly string[] | "all"): void;
  reject(ids: readonly string[] | "all"): void;
  setSuggesting(on: boolean): void;
  appendHtml(html: string): void;
  undo(): void;
  redo(): void;
}

interface Options {
  store: MailStore;
  draft: DraftState;
  ownerName: string;
  now: () => number;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function useComposeBody({ store, draft, ownerName, now }: Options): ComposeBodyApi {
  const localId = draft.localId;
  // Computed once, without side effects; the mount effect below records it in the live sessions.
  const [initial] = useState(() => peekBody(localId, draft.draft.bodyHtml, iso(now())));
  const bodyRef = useRef(initial.body);
  const past = useRef<string[]>([]);
  const future = useRef<string[]>([]);
  const lastSnapshotAt = useRef(0);
  const [renderKey, setRenderKey] = useState(0);
  const [, setVersion] = useState(0);

  const body = bodyRef.current;

  const owner = useCallback((): EditAuthor => ({ author: ownerName, date: iso(now()) }), [ownerName, now]);

  /** Writes the body into the draft and refreshes the view. */
  const commit = useCallback((rerender: boolean) => {
    const current = bodyRef.current!;
    const out = current.draftBody();
    remember(localId, current, out.bodyHtml);
    const stored = store.getSnapshot().drafts[localId]?.draft;
    if (stored && (stored.bodyHtml !== out.bodyHtml || stored.bodyText !== out.bodyText)) store.editDraft(localId, out);
    setVersion((v) => v + 1);
    if (rerender) setRenderKey((k) => k + 1);
  }, [localId, store]);

  const snapshot = useCallback((force: boolean) => {
    const at = now();
    if (!force && at - lastSnapshotAt.current < UNDO_COALESCE_MS) return;
    lastSnapshotAt.current = at;
    past.current = [...past.current, bodyRef.current!.draftBody().bodyHtml].slice(-MAX_UNDO);
    future.current = [];
  }, [now]);

  useEffect(() => {
    remember(localId, bodyRef.current, bodyRef.current.draftBody().bodyHtml);
  }, [localId]);

  const restore = (html: string) => {
    const restored = ComposeBody.fromDraftHtml(html, iso(now()));
    restored.setSuggesting(bodyRef.current!.suggesting());
    bodyRef.current = restored;
    commit(true);
  };

  return {
    markup: body.markupHtml(),
    renderKey,
    changes: body.changes(),
    suggesting: body.suggesting(),
    finalText: body.finalText(),
    onUserInput(finalHtml) {
      const current = bodyRef.current!;
      snapshot(false);
      const wasRedline = current.hasRedline();
      if (!current.userEdit(finalHtml, owner())) return;
      // A redline is re-rendered so new marks appear; plain text is already what the editor shows.
      commit(wasRedline || current.hasRedline());
    },
    accept(ids) {
      snapshot(true);
      bodyRef.current!.accept(ids);
      commit(true);
    },
    reject(ids) {
      snapshot(true);
      bodyRef.current!.reject(ids);
      commit(true);
    },
    setSuggesting(on) {
      bodyRef.current!.setSuggesting(on);
      commit(true);
    },
    appendHtml(html) {
      const current = bodyRef.current!;
      snapshot(true);
      if (current.userEdit(`${current.finalHtml()}${html}`, owner())) commit(true);
    },
    undo() {
      const previous = past.current[past.current.length - 1];
      if (previous === undefined) return;
      past.current = past.current.slice(0, -1);
      future.current = [...future.current, bodyRef.current!.draftBody().bodyHtml].slice(-MAX_UNDO);
      restore(previous);
    },
    redo() {
      const next = future.current[future.current.length - 1];
      if (next === undefined) return;
      future.current = future.current.slice(0, -1);
      past.current = [...past.current, bodyRef.current!.draftBody().bodyHtml].slice(-MAX_UNDO);
      restore(next);
    },
  };
}
