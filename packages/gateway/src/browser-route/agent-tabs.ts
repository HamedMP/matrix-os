import {
  BrowserAgentTabEventSchema,
  BrowserAgentTabIdSchema,
  SHARED_BROWSER_MAX_OWNED_TABS,
  type BrowserAgentTabEvent,
  type BrowserAgentTabList,
  type SharedBrowserActionResult,
  type SharedBrowserState,
} from "@matrix-os/contracts";

type TabMetadata = Pick<SharedBrowserActionResult, "url" | "title">;

export function createBrowserAgentTabs(computerId: string) {
  // Native ownership is bounded by Chrome's agent tab limit. Drop entries as
  // targets disappear or their run ends. The clock outlives individual entries.
  const current = new Map<string, BrowserAgentTabEvent>();
  let revision = 0;
  let runId: string | undefined;
  let notify: ((event: BrowserAgentTabEvent) => void) | undefined;

  function update(state: SharedBrowserState, tabIds: readonly string[], result?: SharedBrowserActionResult) {
    const nextRunId = state.run?.runId;
    const ids = nextRunId && state.phase !== "idle" ? tabIds.slice(0, SHARED_BROWSER_MAX_OWNED_TABS) : [];
    for (const [tabId, previous] of current) {
      if (runId === nextRunId && ids.includes(tabId)) continue;
      current.delete(tabId);
      revision++;
      notify?.({ ...previous, phase: "idle", revision });
    }
    runId = nextRunId;
    for (const tabId of ids) {
      if (!BrowserAgentTabIdSchema.safeParse(tabId).success) continue;
      const previous = current.get(tabId);
      const reported: TabMetadata | undefined =
        result?.tabs?.find((item) => item.targetId === tabId) ?? (result?.targetId === tabId ? result : undefined);
      const url = reported?.url ?? previous?.url;
      const title = reported?.title || (url === previous?.url ? previous?.title : undefined);
      if (previous?.phase === state.phase && previous.url === url && previous.title === title) continue;
      const parsed = BrowserAgentTabEventSchema.safeParse({
        computerId, tabId, agent: true, phase: state.phase, revision: revision + 1,
        ...(url === undefined ? {} : { url }),
        ...(title === undefined ? {} : { title }),
      });
      if (!parsed.success) continue;
      revision = parsed.data.revision;
      current.set(tabId, parsed.data);
      notify?.(parsed.data);
    }
  }

  return {
    update,
    list: (): BrowserAgentTabList => ({ revision, tabs: [...current.values()] }),
    observe(listener: (event: BrowserAgentTabEvent) => void) {
      notify = listener;
      return () => { if (notify === listener) notify = undefined; };
    },
  };
}

export type BrowserAgentTabs = ReturnType<typeof createBrowserAgentTabs>;
