import { describe, expect, it } from "vitest";
import { postHogRestSignInReturn } from "../../packages/platform/src/integration-public-path.js";
import { buildPostAuthRedirectPath } from "../../packages/platform/src/request-routing.js";

const path = "/api/integrations/posthog/oauth/authorize?state=s2.iv.tag.message";

describe("PostHog regional Connect Apps browser sign-in", () => {
  it("keeps the fixed owner consent URL across sign-in", () => {
    expect(buildPostAuthRedirectPath(`https://app.matrix-os.com${path}`)).toBe(path);
    expect(buildPostAuthRedirectPath(`/sign-in?redirect_url=${encodeURIComponent(path)}`)).toBe(path);
  });

  it("rejects extra arguments, different paths, form replays and cross-origin returns", () => {
    expect(postHogRestSignInReturn("GET", `${path}&state=s2.dup.dup.dup`)).toBeNull();
    expect(postHogRestSignInReturn("GET", `/other${path}`)).toBeNull();
    expect(postHogRestSignInReturn("POST", path)).toBeNull();
    const external = encodeURIComponent(`https://outside.test${path}`);
    expect(buildPostAuthRedirectPath(`/sign-in?redirect_url=${external}`)).toBe("/");
  });
});
