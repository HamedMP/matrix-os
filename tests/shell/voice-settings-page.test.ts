import { describe, expect, it } from "vitest";
import { shellVoiceSettingsPage } from "../../shell/src/components/voice/voice-settings-page";

describe("Web Settings · Voice page (LC-11)", () => {
  it("registers as the Voice page and loads the Web component on demand", async () => {
    expect(shellVoiceSettingsPage).toMatchObject({ id: "voice", group: "ai", flag: "studio_v2_voice" });
    expect(typeof await shellVoiceSettingsPage.load()).toBe("function");
  });
});
