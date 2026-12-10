import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Fault detected (Codex round 2 P1-11): the Web agent-toast host was mounted inside Desktop,
// which Web Studio replaces, so a Studio user got no approval/stall toasts. The host must sit
// above the Desktop/Studio view switch (ShellHome), exactly once.
describe("Web agent notification host mount", () => {
  it("lives in ShellHome above the view switch and not inside Desktop", async () => {
    const root = join(__dirname, "../../shell/src/components");
    const [shellHome, desktop] = await Promise.all([readFile(join(root, "ShellHome.tsx"), "utf8"), readFile(join(root, "Desktop.tsx"), "utf8")]);
    expect(shellHome).toMatch(/<AgentNotificationHost\s*\/>/);
    expect(shellHome.indexOf("<AgentNotificationHost")).toBeGreaterThan(shellHome.indexOf("<WebViewHost"));
    expect(desktop).not.toMatch(/<AgentNotificationHost\s*\/>/);
  });
});
