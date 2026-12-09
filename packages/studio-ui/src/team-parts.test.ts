import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AVATAR_COLORS, avatarColorFor } from "./components/member-tile";
import { inboxRowBorder } from "./components/activity";
import { mascotFor } from "./components/mascot";

// Guards the Team parts: every brand logo ships a non-empty SVG, and a person keeps one avatar colour
// everywhere (sidebar, roster, board), whatever the screen.
const root = resolve(__dirname, "..");
const BRANDS = ["github", "gitlab", "gmail", "googledrive", "jira", "linear", "slack", "stripe"];

describe("studio-ui team parts", () => {
  it("ships every brand logo as a 24px SVG", () => {
    for (const brand of BRANDS) {
      const file = join(root, "src/assets/logos/brands", `${brand}.svg`);
      expect(existsSync(file), brand).toBe(true);
      const svg = readFileSync(file, "utf8");
      expect(svg, brand).toMatch(/<svg[^>]*viewBox="0 0 24(\.\d+)? 24"/);
    }
  });

  it("gives a person the same avatar colour every time", () => {
    expect(avatarColorFor("user_yuhan")).toBe(avatarColorFor("user_yuhan"));
    const spread = new Set(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map(avatarColorFor));
    expect(spread.size).toBeGreaterThan(1);
    for (const color of spread) expect(AVATAR_COLORS).toContain(color);
  });

  it("outlines only the selected inbox row, in its kind's colour", () => {
    expect(inboxRowBorder(false, "failed")).toContain("border-border-default");
    expect(inboxRowBorder(true, "failed")).toContain("border-status-failed");
    expect(inboxRowBorder(true, "needs-you")).toContain("border-status-needs-you");
  });

  it("ships the 3D mascots small and keeps an agent's look stable", () => {
    for (const name of ["engineer-sky", "ops-leaf", "rabbit-paused"]) {
      const file = join(root, "src/assets/mascots", `${name}.webp`);
      expect(existsSync(file), name).toBe(true);
      expect(readFileSync(file).length, name).toBeLessThan(40_000);
    }
    expect(mascotFor("ws4-agents")).toBe(mascotFor("ws4-agents"));
  });
});
