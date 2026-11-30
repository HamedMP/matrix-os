import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFactoryRegistry, type FactoryRegistry } from "../../../../packages/gateway/src/factory/files/registry.js";
import { createFactoryStoreFixture, type FactoryStoreFixture } from "../store/helpers.js";

const SHIPPED = join(import.meta.dirname, "../../../../home/agents/roles");
const TEMPLATE = join(import.meta.dirname, "../../../../home/agents/factories/_template.yaml");

let fx: FactoryStoreFixture;
let home: string;
let registry: FactoryRegistry;
let factoryYaml: string;
const author = "user:user_owner" as const;

beforeEach(async () => {
  fx = await createFactoryStoreFixture();
  home = await mkdtemp(join(tmpdir(), "factory-files-"));
  registry = createFactoryRegistry({ homePath: home, store: fx.store, shippedRolesDir: SHIPPED, log: () => undefined });
  factoryYaml = await readFile(TEMPLATE, "utf8");
});
afterEach(async () => {
  await fx.destroy();
  await rm(home, { recursive: true, force: true });
});

describe("factory file registry", () => {
  it("saves v1 then v2 with message and author, writes the file, and restores v1 as v3", async () => {
    expect(await registry.saveFactory("matrix-os", factoryYaml, { message: "Create factory", author })).toMatchObject({ ok: true, version: 1, created: true });
    const v2 = factoryYaml.replace("maxRounds: 3", "maxRounds: 2");
    expect(await registry.saveFactory("matrix-os", v2, { message: "Two review rounds", author: "chat:chat_designer", baseVersion: 1 }))
      .toMatchObject({ ok: true, version: 2 });
    expect(await readFile(join(home, "agents/factories/matrix-os.yaml"), "utf8")).toBe(v2);
    expect((await registry.history("factory", "matrix-os")).map((v) => [v.version, v.message, v.author]))
      .toEqual([[2, "Two review rounds", "chat:chat_designer"], [1, "Create factory", author]]);
    expect(await registry.saveFactory("matrix-os", v2, { message: "stale", author, baseVersion: 1 })).toMatchObject({ ok: false, code: "revision_conflict" });

    expect(await registry.restore("factory", "matrix-os", 1, author)).toMatchObject({ ok: true, version: 3 });
    const served = await registry.getFactory("matrix-os");
    expect([served!.version, served!.content, served!.definition.stages[1]]).toEqual([3, factoryYaml, expect.objectContaining({ maxRounds: 3 })]);
    expect((await registry.history("factory", "matrix-os"))[0]).toMatchObject({ version: 3, parentVersion: 1, message: "Restore v1" });
    expect((await registry.getFactory("matrix-os", 2))!.definition.stages[1]).toMatchObject({ maxRounds: 2 });
    expect(await registry.diff("factory", "matrix-os", 1, 2)).toContain("-    maxRounds: 3\n+    maxRounds: 2");
  });

  // Fault detected: a restore confirmed against v1 overwrote a v2 saved after the confirmation.
  it("refuses a restore whose base version is stale, under the file lock", async () => {
    await registry.saveFactory("matrix-os", factoryYaml, { message: "Create factory", author });
    const v2 = factoryYaml.replace("maxRounds: 3", "maxRounds: 2");
    await registry.saveFactory("matrix-os", v2, { message: "Two rounds", author, baseVersion: 1 });
    expect(await registry.restore("factory", "matrix-os", 1, author, undefined, { baseVersion: 1 })).toMatchObject({ ok: false, code: "revision_conflict" });
    expect((await registry.getFactory("matrix-os"))!.version).toBe(2);
    expect(await registry.restore("factory", "matrix-os", 1, author, undefined, { baseVersion: 2 })).toMatchObject({ ok: true, version: 3 });
  });

  it("picks up an owner file edit as a new version with author file", async () => {
    await registry.saveFactory("matrix-os", factoryYaml, { message: "Create factory", author });
    await writeFile(join(home, "agents/factories/matrix-os.yaml"), factoryYaml.replace("maxActiveRuns: 3", "maxActiveRuns: 5"));
    const served = await registry.getFactory("matrix-os");
    expect([served!.version, served!.definition.concurrency.maxActiveRuns]).toEqual([2, 5]);
    expect((await registry.history("factory", "matrix-os"))[0]).toMatchObject({ author: "file", message: "Edited on disk" });
    expect((await registry.getFactory("matrix-os"))!.version).toBe(2);
  });

  // Fault detected: a failed version write cached the file's stats, so later refreshes skipped the disk edit.
  it("records a disk edit on the next refresh after saving its version failed", async () => {
    await registry.saveFactory("matrix-os", factoryYaml, { message: "Create factory", author });
    await writeFile(join(home, "agents/factories/matrix-os.yaml"), factoryYaml.replace("maxActiveRuns: 3", "maxActiveRuns: 5"));
    const append = fx.store.appendFileVersion.bind(fx.store);
    fx.store.appendFileVersion = async () => { throw new Error("database unavailable"); };
    await expect(registry.getFactory("matrix-os")).rejects.toThrow("database unavailable");
    fx.store.appendFileVersion = append;
    const served = await registry.getFactory("matrix-os");
    expect([served!.version, served!.definition.concurrency.maxActiveRuns]).toEqual([2, 5]);
  });

  // Fault detected: a save from the editor's base overwrote a disk edit made after the editor opened.
  it("records a newer disk edit before a save so the save from the old base conflicts", async () => {
    await registry.saveFactory("matrix-os", factoryYaml, { message: "Create factory", author });
    await writeFile(join(home, "agents/factories/matrix-os.yaml"), factoryYaml.replace("maxActiveRuns: 3", "maxActiveRuns: 5"));
    expect(await registry.saveFactory("matrix-os", factoryYaml.replace("maxRounds: 3", "maxRounds: 2"), { message: "x", author, baseVersion: 1 }))
      .toMatchObject({ ok: false, code: "revision_conflict" });
    expect((await registry.history("factory", "matrix-os"))[0]).toMatchObject({ version: 2, author: "file" });
  });

  // Fault detected: a factory naming a missing role stayed invalid after the role was added.
  it("rechecks a factory naming a missing role once the role exists", async () => {
    await mkdir(join(home, "agents/roles"), { recursive: true });
    await mkdir(join(home, "agents/factories"), { recursive: true });
    await writeFile(join(home, "agents/factories/matrix-os.yaml"), factoryYaml.replace("role: reviewer", "role: tester"));
    expect(await registry.getFactory("matrix-os")).toBeNull();
    await writeFile(join(home, "agents/roles/tester.md"), (await registry.getRole("reviewer"))!.content.replace("id: reviewer", "id: tester"));
    expect((await registry.getFactory("matrix-os"))?.version).toBe(1);
  });

  it("reports an invalid edit with issue paths while serving the last valid version", async () => {
    await registry.saveFactory("matrix-os", factoryYaml, { message: "Create factory", author });
    const broken = factoryYaml.replace("next: review", "next: reveiw").replace("maxActiveRuns: 3", "maxActiveRuns: 30");
    await writeFile(join(home, "agents/factories/matrix-os.yaml"), broken);
    expect((await registry.getFactory("matrix-os"))!.version).toBe(1);
    const [summary] = await registry.listFactories();
    expect(summary).toMatchObject({ id: "matrix-os", version: 1, valid: false, origin: "owner" });
    expect(summary!.issues.map((issue) => issue.path.join("."))).toContain("concurrency.maxActiveRuns");
    expect((await registry.detail("factory", "matrix-os"))!.invalidContent).toBe(broken);
    expect(await registry.saveFactory("matrix-os", broken, { message: "x", author })).toMatchObject({ ok: false });
    await writeFile(join(home, "agents/factories/matrix-os.yaml"), factoryYaml.replace("next: review", "next: reveiw"));
    expect((await registry.listFactories())[0]!.issues).toEqual([expect.objectContaining({ code: "unknown_target", path: ["stages", 0, "next"] })]);
  });

  it("refuses a factory whose stages name a role that does not exist", async () => {
    const result = await registry.saveFactory("matrix-os", factoryYaml.replace("role: reviewer", "role: tester"), { message: "x", author });
    expect(result).toMatchObject({ ok: false, issues: [expect.objectContaining({ code: "unknown_role", path: ["stages", 1, "role"] })] });
  });

  it("serves the shipped engineer role until an owner override exists", async () => {
    const shipped = await registry.getRole("engineer");
    expect(shipped).toMatchObject({ version: 1, role: { id: "engineer", harness: "claude" } });
    expect((await registry.listRoles()).find((role) => role.id === "engineer")).toMatchObject({ origin: "shipped", version: 1 });
    const override = shipped!.content.replace("harness: claude", "harness: codex");
    await mkdir(join(home, "agents/roles"), { recursive: true });
    await writeFile(join(home, "agents/roles/engineer.md"), override);
    expect(await registry.getRole("engineer")).toMatchObject({ version: 2, role: { harness: "codex" } });
    expect((await registry.listRoles()).find((role) => role.id === "engineer")).toMatchObject({ origin: "owner", version: 2 });
    expect((await registry.getRole("engineer", 1))!.role.harness).toBe("claude");
  });

  it("ignores template files, symlink-unsafe names and ids that do not match the file", async () => {
    await mkdir(join(home, "agents/factories"), { recursive: true });
    await writeFile(join(home, "agents/factories/_template.yaml"), factoryYaml);
    await writeFile(join(home, "agents/factories/other.yaml"), factoryYaml);
    const list = await registry.listFactories();
    expect(list.map((item) => [item.id, item.valid])).toEqual([["other", false]]);
    expect(await registry.getFactory("../etc")).toBeNull();
  });
});
