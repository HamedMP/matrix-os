import { describe, expect, it } from "vitest";
import { devTokenOwner } from "../../packages/platform/src/api-tokens/routes.js";
import { tokenOwnerIds } from "../../packages/gateway/src/public-api/register";

// Fault: a dev-build convenience becomes an auth bypass in production.
describe("dev-build token owner", () => {
  it("is honoured only with MATRIX_AUTH_ALLOW_INSECURE_DEV=1 outside production", () => {
    expect(devTokenOwner({ MATRIX_AUTH_ALLOW_INSECURE_DEV: "1", MATRIX_PLATFORM_DEV_OWNER: "default" })).toBe("default");
    expect(devTokenOwner({ MATRIX_AUTH_ALLOW_INSECURE_DEV: "1", MATRIX_PLATFORM_DEV_OWNER: "default", NODE_ENV: "production" })).toBeUndefined();
    expect(devTokenOwner({ MATRIX_PLATFORM_DEV_OWNER: "default" })).toBeUndefined();
    expect(devTokenOwner({ MATRIX_AUTH_ALLOW_INSECURE_DEV: "1", MATRIX_PLATFORM_DEV_OWNER: "../x" })).toBeUndefined();
  });

  it("lets a dev gateway accept the dev owner's tokens only without a configured owner and outside production", () => {
    expect(tokenOwnerIds({ MATRIX_CLERK_USER_ID: "user_a" })).toEqual(["user_a"]);
    expect(tokenOwnerIds({ MATRIX_AUTH_ALLOW_INSECURE_DEV: "1" })).toEqual(["default"]);
    expect(tokenOwnerIds({ MATRIX_AUTH_ALLOW_INSECURE_DEV: "1", NODE_ENV: "production" })).toEqual([]);
    expect(tokenOwnerIds({})).toEqual([]);
    expect(tokenOwnerIds({ MATRIX_AUTH_ALLOW_INSECURE_DEV: "1", MATRIX_PLATFORM_DEV_OWNER: "../x" })).toEqual([]);
  });
});
