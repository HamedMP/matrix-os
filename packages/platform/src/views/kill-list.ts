import type { ViewKillList } from '@matrix-os/contracts/view-registry';

/**
 * Views Matrix refuses to launch on every computer (spec 2773 B6), until the
 * Store's `store.catalog.killList()` exists. Adding an entry is a reviewed
 * platform change; computers pick it up within an hour.
 */
export const VIEW_KILL_LIST: ViewKillList = {
  version: 1,
  views: [],
};
