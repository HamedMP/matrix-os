import { describe, expect, it } from "vitest";
import { MATRIX_DEVELOPER_TOOL_IDS } from "../../packages/contracts/src/billing-public.js";
import { DEFAULT_DEVELOPER_TOOLS } from "../../packages/platform/src/developer-tools.js";
import { defaultDeveloperTools, developerToolOptions, nextDeveloperToolsSelection } from "../../shell/src/components/onboarding/developer-tools.js";

describe("Default installs developer tools", () => {
  it("offers every provisionable tool, with Antigravity opt-in and the platform's defaults preselected", () => {
    expect(developerToolOptions.map((tool) => tool.id)).toEqual([...MATRIX_DEVELOPER_TOOL_IDS]);
    expect(developerToolOptions.find((tool) => tool.id === "antigravity")).toEqual({
      id: "antigravity", label: "Antigravity", logoPath: "/agent-logos/antigravity.svg",
    });
    expect(defaultDeveloperTools).toEqual(DEFAULT_DEVELOPER_TOOLS);
    expect(nextDeveloperToolsSelection(defaultDeveloperTools, "antigravity")).toEqual([...DEFAULT_DEVELOPER_TOOLS, "antigravity"]);
  });
});
