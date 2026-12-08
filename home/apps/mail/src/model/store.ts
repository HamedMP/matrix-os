import { applyCache, initialMailState, selectRange, setFocus, toggleSelected } from "./reducers";
import { selectVisibleThreadKeys } from "./selectors";
import { createStoreContext, type MailStoreOptions } from "./store-core";
import { createListActions } from "./store-lists";
import type { ThreadKey } from "./ids";

export type MailStore = ReturnType<typeof createMailStore>;

export function createMailStore(options: MailStoreOptions) {
  const ctx = createStoreContext(initialMailState(options.accounts.map(({ account }) => account)), options);
  const lists = createListActions(ctx);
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
      await Promise.all(ctx.entries().map(({ account }) => lists.loadFolders(account.id)));
      await lists.refreshView();
    },

    async dispose() {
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
  };
}
