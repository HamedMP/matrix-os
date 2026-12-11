const mockResolve = jest.fn<Promise<boolean>, []>();
jest.mock("../../lib/ws17-flags", () => ({ resolveStudioV2Mobile: () => mockResolve() }));

import { LEGACY_SHELL_HREF, STUDIO_SHELL_HREF, legacyRouteRedirect, openShell } from "../../lib/studio/shell-href";

describe("launch lands on the right shell", () => {
  it("opens today's tabs when the flags are off or time out", async () => {
    mockResolve.mockResolvedValueOnce(false);
    const router = { replace: jest.fn() };
    await openShell(router);
    expect(router.replace).toHaveBeenCalledWith(LEGACY_SHELL_HREF);
    expect(legacyRouteRedirect("/agents")).toBe("/agents");
  });

  it("opens Studio when studio_v2 and studio_v2_mobile are on, and then redirects old tabs", async () => {
    mockResolve.mockResolvedValueOnce(true);
    const router = { replace: jest.fn() };
    await openShell(router);
    expect(router.replace).toHaveBeenCalledWith(STUDIO_SHELL_HREF);
    expect(legacyRouteRedirect("/agents")).toBe("/inbox");
  });
});
