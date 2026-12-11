jest.mock("posthog-react-native", () => ({ PostHogMaskView: () => null }));

import { sanitizeScreenName } from "../../lib/analytics";

describe("Studio v2 screen names carry no ids (Codex run 3 P0)", () => {
  it("replaces the computer and item in every detail route", () => {
    expect(sanitizeScreenName("/session/alice:mac/tws_1:tt_2")).toBe("/session/:computer/:id");
    expect(sanitizeScreenName("/inbox-item/alice:primary/inb_7")).toBe("/inbox-item/:computer/:id");
    expect(sanitizeScreenName("/rabbit/alice:primary/rb_1")).toBe("/rabbit/:computer/:id");
    expect(sanitizeScreenName("/store/alice:primary/notes")).toBe("/store/:computer/:id");
    expect(sanitizeScreenName("/store")).toBe("/store");
    expect(sanitizeScreenName("/studio")).toBe("/studio");
  });
});
