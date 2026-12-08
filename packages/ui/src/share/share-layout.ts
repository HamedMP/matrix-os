/**
 * Which share surface `SharePanel` renders (spec 2789 B1). The audience-list
 * dialog is behind `studio_v2` + `studio_v2_team_org`; renderers configure the
 * flag hook once at startup (from their WS-11 registration module), before the
 * first render, so the hook order never changes. Default: the tabbed panel.
 */
type LayoutHook = () => boolean;

let useAudienceLayoutHook: LayoutHook = () => false;

export function configureShareAudienceLayout(hook: LayoutHook): void {
  useAudienceLayoutHook = hook;
}

export function useShareAudienceLayout(): boolean {
  return useAudienceLayoutHook();
}

/** Access-request source for the owner's request banner (spec 2789 B2); null until a renderer configures it. */
let accessRequestSource: import("./RequestsBanner").AccessRequestSource | null = null;

export function configureShareAccessRequests(source: import("./RequestsBanner").AccessRequestSource | null): void {
  accessRequestSource = source;
}

export function shareAccessRequestSource(): import("./RequestsBanner").AccessRequestSource | null {
  return accessRequestSource;
}
