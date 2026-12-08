jest.mock("../../lib/client", () => ({ useMobileClient: () => ({}), SessionRefusedError: class extends Error {} }));

import { studioStorageScope } from "../../lib/studio/use-session-actions";

describe("where a phone keeps queued edits and prefs (Codex run 2 P1)", () => {
  it("keys a signed-in owner by account", () => {
    expect(studioStorageScope("user_1", [])).toBe("user_1");
  });

  it("keys each self-hosted gateway by its address, so A's queued rename never replays against B", () => {
    const a = studioStorageScope(null, [{ kind: "self_hosted", baseUrl: "https://a.example" }]);
    const b = studioStorageScope(null, [{ kind: "self_hosted", baseUrl: "https://b.example" }]);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^self-hosted:/);
  });

  it("has no scope until the self-hosted gateway is known", () => {
    expect(studioStorageScope(null, [])).toBeNull();
  });
});
