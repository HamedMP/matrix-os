import { describe, expect, it } from "vitest";
import { iconCandidates } from "./api";
import { installError, stepState } from "./install-model";
import { categoryLabel, groupComputerApps, listingMeta, pushRecent, RECENTS_MAX, safeLaunchPath } from "./model";

const app = (slug: string, name: string, category = "work") => ({ slug, name, description: "", category, launchUrl: `/apps/${slug}/` });

describe("apps model", () => {
  it("only opens app paths the computer serves", () => {
    expect(safeLaunchPath("/apps/2048")).toBe("/apps/2048/");
    expect(safeLaunchPath("/apps/notes/")).toBe("/apps/notes/");
    expect(safeLaunchPath("/apps/../api/secrets")).toBeNull();
    expect(safeLaunchPath("https://evil.example/apps/x")).toBeNull();
    expect(safeLaunchPath("/apps/x\" onload=\"y")).toBeNull();
  });

  it("keeps recents unique, newest first and capped", () => {
    let recents: string[] = [];
    for (let index = 0; index < RECENTS_MAX + 3; index += 1) recents = pushRecent(recents, `app-${index}`);
    recents = pushRecent(recents, "app-5");
    expect(recents[0]).toBe("app-5");
    expect(new Set(recents).size).toBe(recents.length);
    expect(recents.length).toBe(RECENTS_MAX);
  });

  it("groups games apart and searches name and description", () => {
    const groups = groupComputerApps([app("tetris", "Tetris", "games"), app("notes", "Notes"), app("docs", "Docs")]);
    expect(groups.apps.map((item) => item.name)).toEqual(["Docs", "Notes"]);
    expect(groups.games.map((item) => item.name)).toEqual(["Tetris"]);
    expect(groupComputerApps([app("notes", "Notes")], "tet").apps).toEqual([]);
  });

  it("never shows a rating for a listing nobody rated", () => {
    expect(listingMeta({ category: "home-life", rating: { average: 0, count: 0 }, installCount: 0 })).toBe("Home & life · New");
    expect(listingMeta({ category: "money", rating: { average: 4.84, count: 12 }, installCount: 30 })).toBe("Money · ★ 4.8");
    expect(categoryLabel("some-thing")).toBe("Some thing");
  });

  it("reads icons only for safe slugs", () => {
    expect(iconCandidates("v3-2048")).toEqual(["/files/system/icons/v3-2048.png", "/files/system/icons/v3-2048.svg"]);
    expect(iconCandidates("../secret")).toEqual([]);
  });

  it("walks the five install lines and says what failed in plain words", () => {
    expect(stepState({ state: "tables", stepsDone: 2, failedStep: null }, 1)).toBe("done");
    expect(stepState({ state: "tables", stepsDone: 2, failedStep: null }, 2)).toBe("current");
    expect(stepState({ state: "failed", stepsDone: 3, failedStep: 3 }, 3)).toBe("current");
    expect(stepState({ state: "installed", stepsDone: 5, failedStep: null }, 4)).toBe("done");
    expect(installError({ status: 409, code: "busy" })).toMatch(/Another install/);
    expect(installError({ status: 500, code: "something_new" })).toBe("Couldn’t install it. Try again.");
  });
});
