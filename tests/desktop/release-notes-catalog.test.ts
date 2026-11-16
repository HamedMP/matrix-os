import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_RELEASE_NOTES_HIGHLIGHTS,
  ReleaseNotesSchema,
  compareReleaseVersions,
} from "../../desktop/src/shared/release-notes";
import {
  BUNDLED_RELEASE_NOTES,
  buildReleaseNotesCatalog,
  whatsNewEntries,
} from "../../desktop/src/renderer/src/features/updates/release-notes-catalog";

const valid = {
  version: "0.1.24",
  channel: "canary",
  date: "2026-11-16",
  title: "Your agents, at a glance",
  summary: "See which coding agents are running.",
  highlights: [{ title: "Agent status everywhere", body: "Agents report status.", surfaces: ["web-desktop"] }],
  items: [{ kind: "new", text: "Set up GitHub from Settings." }],
};

describe("release notes schema", () => {
  it("accepts the seeded 0.1.24 notes and defaults the locale to English", () => {
    const seed = JSON.parse(readFileSync(join(process.cwd(), "release-notes/0.1.24.json"), "utf8"));
    const parsed = ReleaseNotesSchema.parse(seed);
    expect(parsed.title).toBe("Your agents, at a glance");
    expect(ReleaseNotesSchema.parse(valid).locale).toBe("en");
  });

  it("rejects unknown fields, unknown surfaces and unbounded content", () => {
    expect(ReleaseNotesSchema.safeParse({ ...valid, extra: true }).success).toBe(false);
    expect(
      ReleaseNotesSchema.safeParse({
        ...valid,
        highlights: [{ title: "x", body: "y", surfaces: ["electron"] }],
      }).success,
    ).toBe(false);
    expect(ReleaseNotesSchema.safeParse({ ...valid, title: "x".repeat(500) }).success).toBe(false);
    expect(
      ReleaseNotesSchema.safeParse({
        ...valid,
        highlights: Array.from({ length: MAX_RELEASE_NOTES_HIGHLIGHTS + 1 }, () => valid.highlights[0]),
      }).success,
    ).toBe(false);
  });

  it("only accepts bundled media file names, never URLs or paths", () => {
    const withMedia = (media: string) =>
      ReleaseNotesSchema.safeParse({ ...valid, highlights: [{ title: "x", body: "y", media }] }).success;
    expect(withMedia("agent-status.webp")).toBe(true);
    expect(withMedia("https://tracker.example/pixel.png")).toBe(false);
    expect(withMedia("../secret.png")).toBe(false);
  });

  it("orders versions numerically, with prereleases before their release", () => {
    expect(compareReleaseVersions("0.1.10", "0.1.9")).toBeGreaterThan(0);
    expect(compareReleaseVersions("0.2.0-canary.1", "0.2.0")).toBeLessThan(0);
    expect(compareReleaseVersions("1.0.0", "1.0.0")).toBe(0);
  });
});

describe("release notes catalog", () => {
  it("lists bundled releases newest first and skips invalid files with a warning", () => {
    const warn = vi.fn();
    const catalog = buildReleaseNotesCatalog(
      {
        "/release-notes/0.1.9.json": { ...valid, version: "0.1.9" },
        "/release-notes/0.1.10.json": { ...valid, version: "0.1.10" },
        "/release-notes/broken.json": { version: "nope" },
      },
      warn,
    );
    expect(catalog.map((entry) => entry.version)).toEqual(["0.1.10", "0.1.9"]);
    expect(warn).toHaveBeenCalledWith("[whats-new] skipped invalid release notes:", "broken.json");
  });

  it("keeps one entry per version", () => {
    const warn = vi.fn();
    const catalog = buildReleaseNotesCatalog(
      { "/a/0.1.9.json": { ...valid, version: "0.1.9" }, "/b/0.1.9.json": { ...valid, version: "0.1.9" } },
      warn,
    );
    expect(catalog).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith("[whats-new] skipped duplicate release notes:", "0.1.9.json");
  });

  it("bundles the repository release-notes directory into the renderer", () => {
    expect(BUNDLED_RELEASE_NOTES.some((entry) => entry.version === "0.1.24")).toBe(true);
  });

  it("falls back to the update's markdown notes when its version has no structured notes", () => {
    const catalog = buildReleaseNotesCatalog({ "/x/0.1.24.json": valid }, vi.fn());
    const entries = whatsNewEntries(catalog, {
      version: "0.1.25",
      releaseDate: "2026-11-23T09:00:00.000Z",
      notes: "## Fixed\n\n- Faster",
    });
    expect(entries.map((entry) => [entry.version, entry.kind])).toEqual([
      ["0.1.25", "markdown"],
      ["0.1.24", "structured"],
    ]);
    expect(whatsNewEntries(catalog, { version: "0.1.24", notes: "ignored" })).toHaveLength(1);
    expect(whatsNewEntries(catalog, null)).toHaveLength(1);
  });
});
