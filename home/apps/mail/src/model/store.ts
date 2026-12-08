import { applyCache, clearSelection, initialMailState, moveFocus, selectAll, selectRange, setFocus, toggleSelected } from "./reducers";
import { selectTargetKeys, selectVisibleThreadKeys } from "./selectors";
import { createStoreContext, type MailStoreOptions } from "./store-core";
import { createListActions } from "./store-lists";
import { createDraftActions } from "./store-drafts";
import { createTriageActions, type ProviderTriageKind, type TriageOptions } from "./store-triage";
import type { MailCommand } from "./keyboard";
import type { ThreadKey } from "./ids";

export type MailStore = ReturnType<typeof createMailStore>;
export type MailCommandEffect = "focusSearch" | "showComposer" | null;
export const SNOOZE_CHECK_MS = 60_000;

export function createMailStore(options: MailStoreOptions) {
  const ctx = createStoreContext(initialMailState(options.accounts.map(({ account }) => account)), options);
  const lists = createListActions(ctx);
  const triage = createTriageActions(ctx);
  const drafts = createDraftActions(ctx, lists);
  let snoozeTimer: unknown = null;
  lists.onOpened = (key) => {
    if (ctx.markReadOnOpen && ctx.get().threads[key]?.unread) void triage.triage("markRead", { keys: [key], recordUndo: false });
  };
  const visible = () => selectVisibleThreadKeys(ctx.get(), ctx.now(), ctx.timeZone);

  return {
    subscribe: ctx.subscribe,
    getSnapshot: ctx.get,

    async start() {
      try {
        const cached = await ctx.cache.load(ctx.entries().map(({ account }) => account.id));
        ctx.set((state) => applyCache(state, cached));
      } catch (error: unknown) {
        ctx.log("cache.load.failed", error);
        ctx.set((state) => ({ ...state, cacheLoaded: true }));
      }
      if (ctx.isDisposed()) return;
      triage.wakeDueSnoozes();
      if (snoozeTimer === null) snoozeTimer = ctx.timers.setInterval(triage.wakeDueSnoozes, SNOOZE_CHECK_MS);
      await Promise.all(ctx.entries().map(({ account }) => lists.loadFolders(account.id)));
      await lists.refreshView();
    },

    async dispose() {
      if (snoozeTimer !== null) ctx.timers.clearInterval(snoozeTimer);
      snoozeTimer = null;
      drafts.dispose();
      await triage.drain();
      await ctx.flushCache();
      ctx.dispose();
    },

    openView: lists.openView,
    refresh: lists.refreshView,
    loadMore: lists.loadMore,
    loadFolders: lists.loadFolders,
    openThread: lists.openThread,
    closeThread: lists.closeThread,
    prefetchThread: lists.prefetchThread,
    visibleThreadKeys: visible,
    setFilter: lists.setFilter,
    search: lists.runSearch,
    focus: (key: ThreadKey | null) => ctx.set((state) => setFocus(state, key)),
    toggleSelect: (key: ThreadKey) => ctx.set((state) => toggleSelected(state, key)),
    selectRangeTo: (key: ThreadKey) => ctx.set((state) => selectRange(state, key, visible())),
    selectAllVisible: () => ctx.set((state) => selectAll(state, visible())),
    clearSelection: () => ctx.set(clearSelection),
    clearError: () => ctx.set((state) => state.error ? { ...state, error: null } : state),

    triage: (kind: ProviderTriageKind, input?: TriageOptions) => triage.triage(kind, input),
    archive: (keys?: ThreadKey[]) => triage.triage("archive", { keys }),
    trash: (keys?: ThreadKey[]) => triage.triage("trash", { keys }),
    moveTo: (folderId: string, keys?: ThreadKey[]) => triage.triage("move", { keys, toFolderId: folderId }),
    label: (folderId: string, keys?: ThreadKey[]) => triage.triage("label", { keys, toFolderId: folderId }),
    markRead: (read: boolean, keys?: ThreadKey[]) => triage.triage(read ? "markRead" : "markUnread", { keys }),
    setFlag: (flagged: boolean, keys?: ThreadKey[]) => triage.triage(flagged ? "flag" : "unflag", { keys }),
    snooze: triage.snooze,
    unsnooze: triage.unsnooze,
    undo: triage.undo,
    dismissUndo: triage.dismissUndo,
    compose: drafts.compose,
    respond: drafts.respond,
    editProviderDraft: drafts.editProviderDraft,
    editDraft: drafts.editDraft,
    saveDraft: drafts.saveDraft,
    closeDraft: drafts.closeDraft,
    openDraft: drafts.openDraft,
    discardDraft: drafts.discardDraft,
    sendDraft: drafts.sendDraft,

    async runCommand(command: MailCommand): Promise<{ handled: boolean; effect: MailCommandEffect }> {
      const state = ctx.get();
      switch (command) {
        case "focusNext":
        case "focusPrevious":
        case "extendNext":
        case "extendPrevious": {
          const direction = command.endsWith("Next") ? 1 : -1;
          ctx.set((current) => moveFocus(current, direction, visible(), command.startsWith("extend")));
          const focused = ctx.get().focused;
          if (state.openThread && focused && focused !== state.openThread.key) await lists.openThread(focused);
          break;
        }
        case "open":
          if (state.focused) await lists.openThread(state.focused);
          break;
        case "close":
          if (state.openThread) lists.closeThread();
          else ctx.set(clearSelection);
          break;
        case "archive":
        case "trash":
        case "markRead":
        case "markUnread":
          await triage.triage(command);
          break;
        case "toggleFlag": {
          const keys = selectTargetKeys(state);
          await triage.triage(keys.every((key) => state.threads[key]?.flagged) ? "unflag" : "flag", { keys });
          break;
        }
        case "search":
          return { handled: true, effect: "focusSearch" };
        case "compose":
          return { handled: Boolean(drafts.compose()), effect: "showComposer" };
        case "reply":
        case "replyAll":
        case "forward":
          return { handled: Boolean(await drafts.respond(command)), effect: "showComposer" };
        case "toggleSelect":
          if (state.focused) ctx.set((current) => toggleSelected(current, state.focused!));
          break;
        case "undo":
          await triage.undo();
          break;
        case "selectAll":
          ctx.set((current) => selectAll(current, visible()));
          break;
        case "clearSelection":
          ctx.set(clearSelection);
          break;
        default:
          return { handled: false, effect: null };
      }
      return { handled: true, effect: null };
    },
  };
}
