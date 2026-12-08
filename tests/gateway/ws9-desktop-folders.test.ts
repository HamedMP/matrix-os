import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import {
  OsViewStateWithExtrasResponseSchema,
  desktopFolderAtPoint,
  desktopFolderPreview,
  desktopIconsOutsideFolders,
  moveAppIntoDesktopFolder,
  type DesktopFolder,
} from "@matrix-os/contracts";
import { OsViewStateRepository } from "../../packages/gateway/src/os-view-state/repository.js";
import { createOsViewStateRoutes } from "../../packages/gateway/src/os-view-state/routes.js";

const hex = (seed: number) => seed.toString(16).padStart(32, "0");
const folder = (seed: number, items: string[] = [], x = 20, y = 20): DesktopFolder => ({
  folderId: `osvf_${hex(seed)}`, name: `Folder ${seed}`, items, x, y,
});

describe("WS-9 Desktop folders and aliases on the gateway", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: OsViewStateRepository;
  let app: Hono;
  let seq = 0;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new OsViewStateRepository(pglite.dialect);
    await repository.bootstrap();
    app = new Hono();
    app.route("/api/os-view-state", createOsViewStateRoutes({ repository, getOwnerId: () => "owner-1", desktopExtrasEnabled: () => true }));
    seq = 0;
  });

  afterEach(async () => {
    await repository.destroy();
  });

  async function current() {
    return OsViewStateWithExtrasResponseSchema.parse(await (await app.request("/api/os-view-state?include=desktopExtras")).json());
  }

  async function patchExtras(desktopExtras: unknown) {
    const state = await current();
    seq += 1;
    return app.request("/api/os-view-state", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: state.revision, mutationId: `osvm_${hex(seq)}`, patch: { desktopExtras } }),
    });
  }

  it("stores folders and reads them back", async () => {
    const response = await patchExtras({ folders: [folder(1, ["__chat__", "__terminal__"])] });
    expect(response.status).toBe(200);
    expect((await current()).desktopExtras.folders).toEqual([folder(1, ["__chat__", "__terminal__"])]);
  });

  it("refuses a 65th folder and a 65th item without writing", async () => {
    const tooManyFolders = Array.from({ length: 65 }, (_, index) => folder(index + 1));
    expect((await patchExtras({ folders: tooManyFolders })).status).toBe(400);
    const tooManyItems = [folder(1, Array.from({ length: 65 }, (_, index) => `apps/app-${index}`))];
    expect((await patchExtras({ folders: tooManyItems })).status).toBe(400);
    expect((await current()).revision).toBe(1);
  });

  it("refuses an alias path that climbs out with .. or is absolute", async () => {
    const alias = (path: string) => ({
      aliasId: `osva_${hex(1)}`, name: "Notes", x: 20, y: 20, inDock: false,
      target: { kind: "files-folder", computerId: "computer:main", path },
    });
    expect((await patchExtras({ aliases: [alias("projects/../../etc")] })).status).toBe(400);
    expect((await patchExtras({ aliases: [alias("/etc")] })).status).toBe(400);
    expect((await patchExtras({ aliases: [alias("projects/site")] })).status).toBe(200);
    expect((await current()).desktopExtras.aliases[0]?.target).toEqual({ kind: "files-folder", computerId: "computer:main", path: "projects/site" });
  });

  it("refuses duplicate folder ids", async () => {
    expect((await patchExtras({ folders: [folder(1), folder(1)] })).status).toBe(400);
  });
});

describe("WS-9 folder model", () => {
  it("draws an app that is in a folder and on the Desktop only once, in the folder", () => {
    const icons = [{ path: "__chat__", x: 20, y: 20 }, { path: "__terminal__", x: 20, y: 112 }];
    expect(desktopIconsOutsideFolders(icons, [folder(1, ["__chat__"])])).toEqual([{ path: "__terminal__", x: 20, y: 112 }]);
  });

  it("accepts a drop up to 10 px outside the tile and not beyond", () => {
    const folders = [folder(1, [], 100, 100)];
    expect(desktopFolderAtPoint(folders, { x: 90, y: 100 })?.folderId).toBe(`osvf_${hex(1)}`);
    expect(desktopFolderAtPoint(folders, { x: 100 + 64 + 10, y: 120 })?.folderId).toBe(`osvf_${hex(1)}`);
    expect(desktopFolderAtPoint(folders, { x: 89, y: 100 })).toBeNull();
  });

  it("moves an app between folders, never into a full one", () => {
    const moved = moveAppIntoDesktopFolder([folder(1, ["__chat__"]), folder(2)], `osvf_${hex(2)}`, "__chat__");
    expect(moved?.map((entry) => entry.items)).toEqual([[], ["__chat__"]]);
    const full = folder(3, Array.from({ length: 64 }, (_, index) => `apps/a${index}`));
    expect(moveAppIntoDesktopFolder([full], full.folderId, "__chat__")).toBeNull();
  });

  it("previews 2×2 up to four apps, 3×3 from five, and nothing when empty", () => {
    expect(desktopFolderPreview([])).toEqual({ columns: 0, shown: [] });
    expect(desktopFolderPreview(["a", "b", "c", "d"]).columns).toBe(2);
    expect(desktopFolderPreview(["a", "b", "c", "d", "e"])).toEqual({ columns: 3, shown: ["a", "b", "c", "d", "e"] });
    expect(desktopFolderPreview(Array.from({ length: 12 }, (_, index) => `a${index}`)).shown).toHaveLength(9);
  });
});
