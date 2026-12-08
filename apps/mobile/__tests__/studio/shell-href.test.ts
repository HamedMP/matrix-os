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

  it("reads native links, which arrive as full URLs (Greptile #4130)", () => {
    expect(legacyRouteRedirect("matrixos://agents", true)).toBe("/inbox");
    expect(legacyRouteRedirect("matrixos:///terminal?tab=2", true)).toBe("/studio?tab=2");
    expect(legacyRouteRedirect("https://app.matrix-os.com/settings", true)).toBe("/more");
    expect(legacyRouteRedirect("matrixos://agents/abc", true)).toBe("matrixos://agents/abc");
    expect(legacyRouteRedirect("matrixos://agents", false)).toBe("matrixos://agents");
  });

  it("changes nothing with the flag off", () => {
    expect(legacyRouteRedirect("/agents", false)).toBe("/agents");
    expect(legacyRouteRedirect("/terminal", false)).toBe("/terminal");
  });
});

describe("opening the shell after flags resolve (Greptile #4130)", () => {
  it("does not navigate when the launch was superseded while flags loaded", async () => {
    // The root layout reports the signed-in account before flags are read.
    require("../../lib/ws17-flags").setWs17FlagIdentity("user_1");
    const { openShell } = require("../../lib/studio/shell-href");
    const replace = jest.fn();
    await openShell({ replace }, () => false);
    expect(replace).not.toHaveBeenCalled();
    await openShell({ replace }, () => true);
    expect(replace).toHaveBeenCalledTimes(1);
  });
});
