import { describe, expect, it } from "vitest";
import { storeListingIcon } from "../../../packages/ui/src/store/store-format.js";

// Figma app/store (3188:146334): Made by Matrix listings show the sculpted gallery art the
// installed app gets (`gallery-<id>`), not the line icon; community listings keep their own icon.
describe("storeListingIcon", () => {
  it("uses the gallery art for a Made by Matrix listing", () => {
    expect(storeListingIcon({ firstParty: true, slug: "agenda", icon: { type: "system", slug: "agenda" } }))
      .toEqual({ type: "system", slug: "gallery-agenda" });
  });

  it("keeps a community listing's own icon", () => {
    const icon = { type: "artifact", sha256: "a".repeat(64) } as const;
    expect(storeListingIcon({ firstParty: false, slug: "x", icon })).toBe(icon);
    expect(storeListingIcon({ firstParty: false, slug: "notes", icon: { type: "system", slug: "notes" } }))
      .toEqual({ type: "system", slug: "notes" });
  });

  it("falls back to the listing icon when the gallery slug would be too long", () => {
    const slug = "a".repeat(60);
    expect(storeListingIcon({ firstParty: true, slug, icon: { type: "system", slug: "notes" } }))
      .toEqual({ type: "system", slug: "notes" });
  });
});
