import { describe, expect, it } from "vitest";
import { parseSettingsConnectLink } from "../../packages/contracts/src/settings-deep-link";

// Detects: apps opening arbitrary Settings sections or passing free-form parameters (D29).
describe("D29 Settings deep links from apps", () => {
  it("accepts exactly settings://integrations?connect=<service> for the four services", () => {
    for (const service of ["google_calendar", "gmail", "google_drive", "outlook"] as const) {
      expect(parseSettingsConnectLink(`settings://integrations?connect=${service}`)).toEqual({ section: "integrations", connect: service });
    }
  });

  it("refuses every other settings:// path, service or extra parameter", () => {
    for (const value of [
      "settings://integrations",
      "settings://integrations?connect=slack",
      "settings://integrations?connect=gmail&next=evil",
      "settings://billing?connect=gmail",
      "settings://agents-providers",
      "settings://integrations/?connect=gmail",
      "SETTINGS://integrations?connect=gmail",
      "settings://integrations?connect=gmail#x",
    ]) expect(parseSettingsConnectLink(value)).toBeNull();
  });
});
