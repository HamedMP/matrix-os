import { expect, it } from "vitest";
import { APP_GALLERY_STARTER_IDENTITIES, isAppGalleryInventoryIdentity, isReservedAppBridgeIdentity, isVerifiedAppGalleryInventoryIdentity, isVerifiedStarterProvenance, starterProvenancePath } from "../../packages/contracts/src/app-gallery-bridge-policy";
import catalog from "../../home/system/app-gallery.json";

it("binds native inventory capabilities to the exact canonical catalog identities", () => {
  expect([...APP_GALLERY_STARTER_IDENTITIES].sort()).toEqual(catalog.apps.map((app) => app.id).sort());
  expect(isAppGalleryInventoryIdentity("app-gallery", "app-gallery")).toBe(true);
  for (const app of catalog.apps) {
    expect(isAppGalleryInventoryIdentity(app.id, app.id)).toBe(true);
    expect(isAppGalleryInventoryIdentity(`custom/${app.id}`, app.id)).toBe(false);
    expect(isAppGalleryInventoryIdentity(app.id, "other")).toBe(false);
  }
});

it("a starter's name alone never authorizes the owner inventory: the gateway must vouch for the folder", () => {
  expect(isVerifiedAppGalleryInventoryIdentity("app-gallery", "app-gallery")).toBe(true);
  for (const app of catalog.apps) {
    expect(isVerifiedAppGalleryInventoryIdentity(app.id, app.id)).toBe(false);
    expect(isVerifiedAppGalleryInventoryIdentity(app.id, app.id, { verifiedStarter: false })).toBe(false);
    expect(isVerifiedAppGalleryInventoryIdentity(app.id, app.id, { verifiedStarter: true })).toBe(true);
    expect(isVerifiedAppGalleryInventoryIdentity(`custom/${app.id}`, app.id, { verifiedStarter: true })).toBe(false);
    expect(starterProvenancePath(app.id)).toBe(`/api/app-gallery/${app.id}/provenance`);
  }
  expect(isVerifiedAppGalleryInventoryIdentity("garden", "garden", { verifiedStarter: true })).toBe(false);
  expect(() => starterProvenancePath("garden")).toThrow();
  for (const answer of [{ starter: true, extra: 1 }, { starter: "true" }, { starter: false }, [true], null, "true", {}]) {
    expect(isVerifiedStarterProvenance(answer)).toBe(false);
  }
  expect(isVerifiedStarterProvenance({ starter: true })).toBe(true);
});

it("reserves every bundled starter and privileged bridge identity from community installs", () => {
  for (const app of catalog.apps) expect(isReservedAppBridgeIdentity(app.id)).toBe(true);
  for (const id of ["app-gallery", "resource-manager", "browser-lab", "matrix-browser", "matrix-cloud-desktop"]) expect(isReservedAppBridgeIdentity(id)).toBe(true);
  for (const id of ["garden", "folio-2", "my-notes"]) expect(isReservedAppBridgeIdentity(id)).toBe(false);
});
