import { describe, expect, it } from "vitest";
import social from "../../../home/apps/social/matrix.json" with { type: "json" };
import catalog from "../../../home/system/app-gallery.json" with { type: "json" };
import { AppGalleryCatalogSchema } from "../../../packages/contracts/src/app-gallery.js";
import {
  deriveStoreIntegrationStates,
  firstPartyListingFromGalleryApp,
  isStoreListingReady,
  storeErrorCopy,
  storeErrorStatus,
  storeMadeForYou,
  validateStoreArtifact,
  validateStoreStorage,
  StoreHomeSchema,
  STORE_CATEGORIES,
  STORE_ERROR_CODES,
  type StoreConnection,
  type StoreWorksWith,
} from "../../../packages/contracts/src/store/index.js";

const NOW = "2026-12-08T00:00:00.000Z";
const gallery = AppGalleryCatalogSchema.parse(catalog);

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/**
 * Codex P1: the platform's checks and the computer's verifier must agree on what an installable
 * artifact is, or a version goes live that no computer can install.
 */
describe("store contracts: one artifact validation for the platform and the computer", () => {
  const file = (path: string, text = "x") => ({ path, bytes: new TextEncoder().encode(text) });
  const vite = (build?: unknown) => file("matrix.json", JSON.stringify({ runtime: "vite", ...(build === undefined ? {} : { build }) }));

  it.each([
    { name: "" }, { slug: "Bad/Slug" }, { version: "v1" },
    { runtimeVersion: "latest" }, { database: "sqlite" }, { permissions: [1] },
    { resources: { memoryMb: 0 } }, { serve: {} }, { hidden: "yes" },
    { distributionStatus: "community" },
  ])("rejects runtime-invalid manifest fields %j", fields => {
    expect(validateStoreArtifact([file("index.html"), file("matrix.json", JSON.stringify({ runtime: "static", ...fields }))])).toEqual({
      ok: false, check: "manifest", detail: "invalid_manifest",
    });
  });

  it("rejects shared scope in community artifacts", () => {
    expect(validateStoreArtifact([file("index.html"), file("matrix.json", '{"scope":"shared"}')])).toEqual({
      ok: false, check: "manifest", detail: "invalid_manifest",
    });
  });

  it("rejects vite output the runtime does not serve", () => {
    expect(validateStoreArtifact([file("custom/index.html"), vite({ command: "vite build", output: "custom" })])).toEqual({
      ok: false, check: "manifest", detail: "invalid_build",
    });
  });

  it("accepts a static app with a root index.html and a vite app with its built entry", () => {
    expect(validateStoreArtifact([file("index.html")])).toMatchObject({ ok: true, runtime: "static", entry: "index.html" });
    expect(validateStoreArtifact([file("index.html"), file("dist/index.html"), vite({ command: "vite build", output: "dist" })])).toMatchObject({ ok: true, runtime: "vite", entry: "dist/index.html" });
  });

  it("refuses a vite app without a build section, or without the entry its build names", () => {
    expect(validateStoreArtifact([file("index.html"), vite()])).toEqual({ ok: false, check: "manifest", detail: "invalid_build" });
    expect(validateStoreArtifact([file("index.html"), file("dist/index.html"), vite({ output: "dist" })])).toEqual({ ok: false, check: "manifest", detail: "invalid_build" });
    expect(validateStoreArtifact([file("index.html"), vite({ command: "vite build", output: "../out" })])).toEqual({ ok: false, check: "manifest", detail: "invalid_build" });
    expect(validateStoreArtifact([file("index.html"), vite({ command: "vite build", output: "dist" })])).toEqual({ ok: false, check: "manifest", detail: "missing_built_entry" });
  });

  it("refuses a static app without index.html, a server runtime and a manifest that is not an object", () => {
    expect(validateStoreArtifact([file("dist/index.html")])).toEqual({ ok: false, check: "manifest", detail: "missing_index_html" });
    expect(validateStoreArtifact([file("index.html"), file("matrix.json", JSON.stringify({ runtime: "node" }))])).toEqual({ ok: false, check: "runtime", detail: "needs_server" });
    expect(validateStoreArtifact([file("index.html"), file("matrix.json", "{ not json")])).toEqual({ ok: false, check: "manifest", detail: "invalid_manifest" });
    expect(validateStoreArtifact([file("index.html"), file("matrix.json", "[]")])).toEqual({ ok: false, check: "manifest", detail: "invalid_manifest" });
  });

  it("refuses unsafe paths, dotfiles, deep paths, duplicates and a nested manifest", () => {
    const deep = Array.from({ length: 17 }, (_, i) => `d${i}`).join("/");
    for (const path of ["/abs.txt", "a\\b.txt", "a//b.txt", "a/./b.txt", "a/../b.txt", ".env", "src/.cache/x", deep]) {
      expect(validateStoreArtifact([file("index.html"), file(path)]), path).toEqual({ ok: false, check: "manifest", detail: "unsafe_path" });
    }
    expect(validateStoreArtifact([file("index.html"), file("a.txt"), file("a.txt")])).toEqual({ ok: false, check: "manifest", detail: "duplicate_path" });
    expect(validateStoreArtifact([file("index.html"), file("extra/Matrix.json", "{}")])).toEqual({ ok: false, check: "manifest", detail: "nested_manifest" });
  });

  it("refuses a file over the per-file limit", () => {
    expect(validateStoreArtifact([file("index.html"), { path: "big.bin", bytes: new Uint8Array(5 * 1024 * 1024 + 1) }])).toEqual({ ok: false, check: "size", detail: "file_too_large" });
  });
  it.each(["indexes", "uniqueIndexes"])("refuses storage %s on undeclared columns", index => {
    const manifest = (column: string) => file("matrix.json", JSON.stringify({
      storage: { tables: { plants: { columns: { name: "text" }, [index]: [column] } } },
    }));
    expect(validateStoreArtifact([file("index.html"), manifest("missing")])).toEqual({
      ok: false, check: "manifest", detail: "invalid_storage",
    });
    expect(validateStoreArtifact([file("index.html"), manifest("name")]).ok).toBe(true);
  });

  it.each(["ctid", "xmin", "xmax", "cmin", "cmax", "tableoid", "oid"])("refuses the PostgreSQL system column %s, which the app database cannot create", column => {
    const manifest = (name: string) => file("matrix.json", JSON.stringify({ storage: { tables: { plants: { columns: { [name]: "text" } } } } }));
    expect(validateStoreArtifact([file("index.html"), manifest(column)])).toEqual({ ok: false, check: "manifest", detail: "invalid_storage" });
    // Only the exact reserved names: a longer name that contains one is an ordinary column.
    expect(validateStoreArtifact([file("index.html"), manifest(`${column}_at`)]).ok).toBe(true);
  });

  it("refuses a path component the host filesystem cannot hold (over 255 UTF-8 bytes)", () => {
    const accepts = (path: string) => validateStoreArtifact([file("index.html"), file(path)]);
    expect(accepts(`assets/${"a".repeat(255)}`).ok).toBe(true);
    expect(accepts(`assets/${"a".repeat(256)}`)).toEqual({ ok: false, check: "manifest", detail: "unsafe_path" });
    expect(accepts(`${"a".repeat(256)}/logo.png`)).toEqual({ ok: false, check: "manifest", detail: "unsafe_path" });
    // 85 three-byte characters are 255 bytes; 86 are 258 bytes in 86 characters.
    expect(accepts(`${"日".repeat(85)}`).ok).toBe(true);
    expect(accepts(`${"日".repeat(86)}`)).toEqual({ ok: false, check: "manifest", detail: "unsafe_path" });
  });

  it.each([
    [["assets", "assets/images/logo.png"]],
    [["assets/images/logo.png", "assets"]],
    [["matrix.json/asset.js"]],
  ])("rejects a directory where extraction needs a file (%j)", paths => {
    expect(validateStoreArtifact([file("index.html"), ...paths.map(path => file(path))])).toEqual({
      ok: false, check: "manifest", detail: "path_conflict",
    });
  });

  it("rejects a manifest over the runtime manifest limit independently of the file limit", () => {
    const text = JSON.stringify({ description: "x".repeat(1024 * 1024) });
    const result = validateStoreArtifact([file("index.html"), file("matrix.json", text)]);
    expect(result.ok ? "accepted" : result.detail).toBe("manifest_too_large");
  });
});

describe("store contracts: first-party listings", () => {
  it("maps every bundled gallery starter to a valid Made by Matrix listing in a known category", () => {
    const listings = gallery.apps.map(app => firstPartyListingFromGalleryApp(app, NOW));
    expect(listings).toHaveLength(31);
    const known = new Set(STORE_CATEGORIES.map(c => c.id));
    for (const listing of listings) {
      expect(listing.firstParty).toBe(true);
      expect(listing.creator.kind).toBe("matrix");
      expect(known.has(listing.category)).toBe(true);
      expect(listing.icon).toEqual({ type: "system", slug: gallery.apps.find(a => listing.slug === a.id)!.icon });
    }
    expect(new Set(listings.map(l => l.id)).size).toBe(31);
  });
});

describe("store contracts: integration states (R-BR-3)", () => {
  const services: StoreWorksWith[] = [
    { id: "gmail", name: "Gmail", optional: false, actions: ["send_email"] },
    { id: "stripe", name: "Stripe", optional: true, actions: [] },
  ];

  it("reports unknown, never needs-connecting, when the inventory read failed", () => {
    expect(deriveStoreIntegrationStates(services, null).map(s => s.state)).toEqual(["unknown", "unknown"]);
    expect(isStoreListingReady({ worksWith: services }, null)).toBe(false);
  });

  it("distinguishes connected, failed, optional and needs-connecting", () => {
    const states = deriveStoreIntegrationStates(services, [{ service: "gmail", status: "expired" }]);
    expect(states).toEqual([{ id: "gmail", state: "failed" }, { id: "stripe", state: "optional" }]);
    expect(deriveStoreIntegrationStates(services, [{ service: "gmail", status: "active" }])[0]?.state).toBe("connected");
    expect(deriveStoreIntegrationStates(services, [])[0]?.state).toBe("needs_connecting");
  });

  it("property: Made for you only ever contains ready listings, at most 6, and is null for an unknown inventory", () => {
    const listings = gallery.apps.map(app => firstPartyListingFromGalleryApp(app, NOW));
    const serviceIds = [...new Set(listings.flatMap(l => l.worksWith.map(s => s.id)))];
    expect(storeMadeForYou(listings, null)).toBeNull();
    const next = rng(42);
    for (let run = 0; run < 300; run += 1) {
      const connections: StoreConnection[] = serviceIds.filter(() => next() < 0.4).map(service => ({ service, status: next() < 0.8 ? "active" : "expired" }));
      const made = storeMadeForYou(listings, connections)!;
      expect(made.length).toBeLessThanOrEqual(6);
      for (const listing of made) {
        expect(listing.worksWith.length).toBeGreaterThan(0);
        expect(isStoreListingReady(listing, connections)).toBe(true);
      }
      if (connections.every(c => c.status !== "active")) expect(made).toEqual([]);
    }
  });
});

describe("store contracts: errors and home", () => {
  it("maps misconfiguration to 503 and never renders an unknown server string", () => {
    expect(storeErrorStatus("unavailable")).toBe(503);
    expect(storeErrorStatus("not_found")).toBe(404);
    for (const code of STORE_ERROR_CODES) expect(storeErrorCopy(code)).toMatch(/^[A-Z].+\.$/);
    expect(storeErrorCopy("ECONNREFUSED postgres://10.0.0.1")).toBe("Something went wrong. Try again.");
  });

  // Codex r6 P0-2. Fault: an org's refusal shown as the member's own permission prompt.
  it("tells an org's refusal apart from the member's own permission prompt", () => {
    expect(STORE_ERROR_CODES).toContain("org_approval_required");
    expect(storeErrorStatus("org_approval_required" as never)).toBe(423);
    expect(storeErrorCopy("org_approval_required")).toBe("This needs your organization's approval first.");
    expect(storeErrorCopy("org_approval_required")).not.toBe(storeErrorCopy("approval_required"));
  });

  it("allows a section to fail or hide on its own without failing the page", () => {
    const parsed = StoreHomeSchema.parse({
      featured: null,
      forYouCandidates: [], sections: { topApps: { status: "error" }, newThisWeek: { status: "ok", items: [] }, madeByMatrix: { status: "ok", items: [] } },
      asOf: NOW,
      stale: false,
    });
    expect(parsed.sections.topApps.status).toBe("error");
  });
});

it("accepts indexes on app database built-ins in the Social storage manifest", () => {
  expect(validateStoreStorage(social.storage).success).toBe(true);
  const posts = social.storage.tables.posts;
  expect(validateStoreStorage({
    tables: { posts: { ...posts, uniqueIndexes: ["id", "updated_at"] } },
  }).success).toBe(true);
  expect(validateStoreStorage({
    tables: { posts: { ...posts, indexes: ["missing_column"] } },
  }).success).toBe(false);
});
