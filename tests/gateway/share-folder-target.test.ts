import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod/v4";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { bootstrapCollaborationDatabase, type OwnerCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import { createProjectInventoryService } from "../../packages/gateway/src/collaboration/project-inventory.js";
import { createGatewayProjectInventorySource } from "../../packages/gateway/src/collaboration/project-inventory-source.js";
import { createProjectManager } from "../../packages/gateway/src/project-manager.js";
import { createProjectRegistry } from "../../packages/gateway/src/project-registry.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const ownerScope = { type: "user", id: "fixture-owner" } as const;
const FolderTarget = z.strictObject({ path: z.string(), projectId: z.string().regex(/^proj_/), projectSlug: z.string().min(1) });

it.each([
  { parentPath: "work/parent", managed: false },
  { parentPath: "projects/parent/repo", managed: true },
])("registers the selected subfolder of $parentPath as a private and exact Share root", async ({ parentPath, managed }) => {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-share-folder-target-"));
  onTestFinished(() => rm(homePath, { recursive: true, force: true }));
  const folder = `${parentPath}/selected`;
  await Promise.all([
    mkdir(join(homePath, folder), { recursive: true }),
    mkdir(join(homePath, parentPath, "sibling"), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(homePath, folder, "selected.txt"), "Selected"),
    writeFile(join(homePath, parentPath, "parent.txt"), "Parent"),
    writeFile(join(homePath, parentPath, "sibling", "sibling.txt"), "Sibling"),
  ]);
  if (managed) {
    const now = new Date().toISOString();
    const registry = createProjectRegistry({ homePath });
    expect(await registry.createConfig("parent", {
      id: "proj_parent", slug: "parent", name: "Parent", kind: "scratch", localPath: join(homePath, parentPath),
      ownerScope, addedAt: now, updatedAt: now,
    })).toBe(true);
  }

  const repository = new ChatRepository((await createTestPGlite()).dialect);
  onTestFinished(async () => { await repository.release(); await repository.kysely.destroy(); });
  await repository.bootstrap();
  const db = repository.kysely as unknown as Kysely<OwnerCollaborationDatabase>;
  await bootstrapCollaborationDatabase(db);
  const manager = createProjectManager({ homePath, ownerDatabase: () => db });
  const app = createWorkspaceRoutes({ homePath, projectManager: manager, getOwnerScope: () => ownerScope, folderRuntimeOwnerId: ownerScope.id });
  const otherOwner = createWorkspaceRoutes({
    homePath, projectManager: manager, getOwnerScope: () => ({ type: "user", id: "different-owner" }), folderRuntimeOwnerId: ownerScope.id,
  });
  const target = (runtime: typeof app, path: string) => runtime.request("/api/projects/folder-target", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }),
  });
  async function register(path: string) {
    const response = await target(app, path);
    expect(response.status).toBe(200);
    return FolderTarget.parse(await response.json());
  }
  const parent = await register(parentPath);
  if (managed) expect(parent.projectId).toBe("proj_parent");
  expect((await target(otherOwner, folder)).status).toBe(403);
  const before = await app.request(`/api/projects/folder-metadata?path=${encodeURIComponent(folder)}`);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({ path: folder, projectId: null, projectSlug: null });
  const registered = await register(folder);
  expect(registered.path).toBe(folder);
  expect(registered.projectId).not.toBe(parent.projectId);
  expect(await register(`${folder}/.`)).toEqual(registered);
  expect(await register(parentPath)).toEqual(parent);
  expect(await manager.getProjectById(ownerScope, registered.projectId)).toMatchObject({
    ok: true, project: { localPath: join(homePath, folder), ownerScope },
  });

  const source = createGatewayProjectInventorySource({
    homePath,
    projects: { get: async (ownerId, projectId) => {
      const result = await manager.getProjectById({ type: "user", id: ownerId }, projectId);
      return result.ok ? { id: result.project.id, ownerId, rootPath: result.project.localPath, updatedAt: result.project.updatedAt } : null;
    } },
    chats: { list: async () => [] }, apps: { get: async () => null },
    canvases: { getProjectCanvas: async () => null }, sessions: { list: async () => [] },
  });
  const inventory = createProjectInventoryService({ homePath, source, confirmationSecret: "fixture-only-folder-inventory-signing" });
  const selected = await inventory.preview({ ownerId: ownerScope.id, projectId: registered.projectId, membershipEffects: [] });
  expect(selected.ownedItems.map(({ kind, id }) => ({ kind, id }))).toEqual([{ kind: "file", id: "selected.txt" }]);
  expect(await db.selectFrom("collaboration_scopes").select("id").execute()).toEqual([]);
  expect(await db.selectFrom("collaboration_grants").select("id").execute()).toEqual([]);
  expect(await db.selectFrom("collaboration_directory_outbox").select("scope_id").execute()).toEqual([]);
});
