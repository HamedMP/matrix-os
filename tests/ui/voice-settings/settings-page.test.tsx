import { describe, expect, it } from "vitest";
import { registerSettingsPage, voiceSettingsPage } from "../../../packages/ui/src/voice-settings/settings-page";

describe("Voice Settings page registration (LC-11)", () => {
  it("describes one AI-group page behind studio_v2_voice", () => {
    expect(voiceSettingsPage({ icon: () => null, load: async () => () => null })).toMatchObject({ id: "voice", group: "ai", label: "Voice", flag: "studio_v2_voice" });
  });

  it("refuses a second page with the same id and frees it on unregister", () => {
    const page = voiceSettingsPage({ icon: () => null, load: async () => () => null });
    const off = registerSettingsPage(page);
    expect(() => registerSettingsPage({ ...page })).toThrow(/duplicate/);
    off();
    registerSettingsPage(page)();
  });
});
