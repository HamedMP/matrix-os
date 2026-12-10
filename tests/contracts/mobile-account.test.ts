import { describe, expect, it } from "vitest";

import { ACCOUNT_SCREEN, accountDevicesRow, sessionDeviceLabel, signInMethodsLabel, signOutLabel } from "../../packages/contracts/src/mobile.js";

describe("M12.10 Account (Figma 3233:11519), shared by Native and Web Mobile", () => {
  it("names each sign-in method once, in the order the account added them", () => {
    expect(signInMethodsLabel({ providers: ["oauth_apple", "oauth_google", "google"], hasPassword: false })).toBe("Apple, Google");
    expect(signInMethodsLabel({ providers: ["github"], hasPassword: true })).toBe("GitHub, Password");
  });

  it("falls back to the email code when the account has no provider or password", () => {
    expect(signInMethodsLabel({ providers: [], hasPassword: false })).toBe("Email code");
    expect(signInMethodsLabel({ providers: ["oauth_custom_sso"], hasPassword: false })).toBe("Email code");
  });

  it("labels a signed-in device from what the session reports", () => {
    expect(sessionDeviceLabel({ deviceType: "iPhone", browserName: "Safari", isMobile: true })).toBe("iPhone");
    expect(sessionDeviceLabel({ deviceType: "Macintosh", browserName: "Chrome", isMobile: false })).toBe("Chrome on Mac");
    expect(sessionDeviceLabel({ deviceType: null, browserName: null, isMobile: false })).toBe("Unknown device");
  });

  it("counts devices with this one first, then up to two more by name", () => {
    expect(accountDevicesRow([
      { current: false, label: "Chrome on Mac" },
      { current: true, label: "iPhone" },
      { current: false, label: "Firefox on Windows" },
      { current: false, label: "Android phone" },
    ], "This iPhone")).toEqual({ count: 4, detail: "This iPhone, Chrome on Mac, Firefox on Windows, 1 more" });
    expect(accountDevicesRow([], "This browser")).toEqual({ count: 0, detail: "This browser" });
  });

  it("signs out of this device only, in neutral words", () => {
    expect(signOutLabel("ios")).toBe("Sign out of this iPhone");
    expect(signOutLabel("android")).toBe("Sign out of this phone");
    expect(signOutLabel("web")).toBe("Sign out of this device");
  });

  it("describes the export as what the account page actually downloads", () => {
    expect(ACCOUNT_SCREEN.exportDetail).toBe("Backed-up files and account records");
    expect(ACCOUNT_SCREEN.deleteAccount).toBe("Delete account");
  });
});
