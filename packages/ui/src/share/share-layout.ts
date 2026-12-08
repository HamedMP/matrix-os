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
