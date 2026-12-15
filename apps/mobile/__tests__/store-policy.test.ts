import { Platform } from "react-native";

import { allowsExternalPurchaseLinks, purchaseMode } from "../lib/store-policy";

describe("allowsExternalPurchaseLinks", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(["ios", "android"] as const)("blocks external purchase links in the %s store build", (os) => {
    expect(allowsExternalPurchaseLinks(os)).toBe(false);
  });

  it("keeps external purchase links in the web build", () => {
    expect(allowsExternalPurchaseLinks("web")).toBe(true);
  });

  it.each(["macos", "windows"] as const)("fails closed for other native platforms (%s)", (os) => {
    expect(allowsExternalPurchaseLinks(os)).toBe(false);
  });

  it("defaults to the running platform", () => {
    jest.replaceProperty(Platform, "OS", "ios");
    expect(allowsExternalPurchaseLinks()).toBe(false);

    jest.replaceProperty(Platform, "OS", "android");
    expect(allowsExternalPurchaseLinks()).toBe(false);

    jest.replaceProperty(Platform, "OS", "web");
    expect(allowsExternalPurchaseLinks()).toBe(true);
  });
});

describe("purchaseMode", () => {
  it("sells through the App Store on iOS only when the server says the app may", () => {
    expect(purchaseMode({ platform: "ios", canPurchaseInApp: true })).toBe("app_store");
    expect(purchaseMode({ platform: "ios", canPurchaseInApp: false })).toBe("none");
    expect(purchaseMode({ platform: "ios", canPurchaseInApp: undefined })).toBe("none");
  });

  it("never sells on Android, even when the server would allow it", () => {
    expect(purchaseMode({ platform: "android", canPurchaseInApp: true })).toBe("none");
  });

  it("links to purchases outside the app on the web only", () => {
    expect(purchaseMode({ platform: "web", canPurchaseInApp: false })).toBe("external");
    expect(purchaseMode({ platform: "web", canPurchaseInApp: true })).toBe("external");
  });

  it.each(["macos", "windows"] as const)("fails closed on %s", (os) => {
    expect(purchaseMode({ platform: os, canPurchaseInApp: true })).toBe("none");
  });

  it("defaults to the running platform", () => {
    jest.replaceProperty(Platform, "OS", "ios");
    expect(purchaseMode({ canPurchaseInApp: true })).toBe("app_store");
    jest.replaceProperty(Platform, "OS", "android");
    expect(purchaseMode({ canPurchaseInApp: true })).toBe("none");
  });
});
