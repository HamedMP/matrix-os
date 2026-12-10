import { expect, it } from "vitest";
import { settingsSectionForPage, studioPageForSection } from "../../shell/src/components/settings/settings-page-ids";

// Lead 87.3 call A: Settings › 'Your computers' opens Settings › Computers through studioHost.openSettings(pageId).
// Electron opens any page id; Web dropped all but Billing/Organization. Studio's registry and Web's classic sections
// name two pages differently. Faults: a Studio link landing on the default page, or Studio showing no page for a
// classic section.
const known = new Set(["computers", "ai-usage", "organization", "billing", "appearance"]);
const isSection = (id: string) => known.has(id);

it("maps Studio page ids to Web sections and back", () => {
  expect(settingsSectionForPage("runtime", isSection)).toBe("computers");
  expect(settingsSectionForPage("usage", isSection)).toBe("ai-usage");
  expect(settingsSectionForPage("organization", isSection)).toBe("organization");
  expect(settingsSectionForPage("not-a-page", isSection)).toBeNull();
  expect(studioPageForSection("computers")).toBe("runtime");
  expect(studioPageForSection("ai-usage")).toBe("usage");
  expect(studioPageForSection("appearance")).toBe("appearance");
});
