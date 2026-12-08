import { legacyRouteRedirect } from "../../lib/studio/shell-href";

describe("legacy route redirects under Studio v2", () => {
  it("moves the old top-level tabs to their Studio v2 home", () => {
    expect(legacyRouteRedirect("/agents", true)).toBe("/inbox");
    expect(legacyRouteRedirect("/agents/", true)).toBe("/inbox");
    expect(legacyRouteRedirect("/terminal", true)).toBe("/studio");
    expect(legacyRouteRedirect("/settings", true)).toBe("/more");
    expect(legacyRouteRedirect("/apps?x=1", true)).toBe("/more?x=1");
  });

  it("keeps deep links to a screen", () => {
    expect(legacyRouteRedirect("/agents/abc", true)).toBe("/agents/abc");
    expect(legacyRouteRedirect("/settings-detail/billing", true)).toBe("/settings-detail/billing");
  });

  it("changes nothing with the flag off", () => {
    expect(legacyRouteRedirect("/agents", false)).toBe("/agents");
    expect(legacyRouteRedirect("/terminal", false)).toBe("/terminal");
  });
});
