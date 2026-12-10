// Outcome (section 91 evidence, t1jb): on the QA and stable doors, which run with the local auth bypass and so have
// no Clerk owner, More opens Customize the rail on a session-only rail; production with no owner still shows none.
// Faults detected: the picker unreachable on every evidence door, the session-only rail leaking into production.
import { describe, expect, it } from "vitest";
import { webRailSessionFallback } from "../../shell/src/components/studio/web-rail-fallback";

describe("webRailSessionFallback", () => {
  it("is on for development and for the local auth bypass", () => {
    expect(webRailSessionFallback({ NODE_ENV: "development" })).toBe(true);
    expect(webRailSessionFallback({ NODE_ENV: "production", NEXT_PUBLIC_E2E_TEST_BYPASS: "1" })).toBe(true);
  });

  it("is off in production without the bypass, so no owner means no picker", () => {
    expect(webRailSessionFallback({ NODE_ENV: "production" })).toBe(false);
    expect(webRailSessionFallback({ NODE_ENV: "production", NEXT_PUBLIC_E2E_TEST_BYPASS: "0" })).toBe(false);
  });
});
