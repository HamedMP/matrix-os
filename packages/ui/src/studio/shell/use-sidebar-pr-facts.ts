import { useMemo } from "react";
import { useStudioPrFacts } from "../../source-control/pr-facts.js";
import { sidebarPrFolders, withSidebarPrFacts } from "../model/sidebar-pr-facts.js";
import type { SidebarSources } from "../model/sidebar-model.js";

/**
 * Inbox per-row actions, item 3: the sources with `computerId`'s PR facts (fid-files-office `useStudioPrFacts`, batched,
 * a minute's cache, refreshed while mounted so a merge auto-settles). One call per computer the host can ask; the
 * folder list is memoized on that computer's source, so a render with the same folders never refetches.
 */
export function useSidebarPrFacts(sources: SidebarSources, computerId: string | null, cacheScope?: string): SidebarSources {
  const computer = computerId ? sources.computers.find((entry) => entry.id === computerId) : undefined;
  const folders = useMemo(() => sidebarPrFolders(computer), [computer]);
  const facts = useStudioPrFacts(computer ? computerId : null, folders, cacheScope);
  return useMemo(() => (computerId ? withSidebarPrFacts(sources, computerId, facts) : sources), [sources, computerId, facts]);
}
