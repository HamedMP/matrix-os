/**
 * The employee identity service (spec 2730 "Employees") over the real store:
 * per-employee serialization of avatar changes and Slack-safe personas.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FactoryAvatarType } from "@matrix-os/contracts/factory";
import { FactorySlackPostRequestSchema } from "@matrix-os/contracts/factory";
import type { FactoryAvatarFiles } from "../../../../packages/gateway/src/factory/identity/avatar-files.js";
import { AVATAR_PENDING_PER_EMPLOYEE_MAX, avatarEtag, createEmployeeIdentityService } from "../../../../packages/gateway/src/factory/identity/service.js";
import { createCoordinatorFixture, type CoordinatorFixture } from "../coordinator/helpers.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 9, 9]);
const PNG_2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6, 7, 8]);

/**
 * Avatar files with the real write shape (rename into place, then remove the
 * other types) and a yield between the two steps, so overlapping writes
 * interleave the way they do on disk.
 */
function yieldingAvatarFiles(): FactoryAvatarFiles & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  const types: FactoryAvatarType[] = ["png", "jpeg", "webp"];
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
  return {
    files,
    async write(id, type, bytes) {
      await tick();
      files.set(`${id}.${type}`, bytes);
      await tick();
      for (const other of types) if (other !== type) files.delete(`${id}.${other}`);
    },
    async read(id, type) {
      const bytes = files.get(`${id}.${type}`);
      return bytes ? Buffer.from(bytes) : null;
    },
    async remove(id) {
      await tick();
      for (const type of types) files.delete(`${id}.${type}`);
    },
    start() {},
    stop() {},
  };
}

let fx: CoordinatorFixture;
beforeEach(async () => {
  fx = await createCoordinatorFixture();
});
afterEach(async () => {
  await fx.destroy();
});

describe("employee identity service", () => {
  // Fault detected: two overlapping photo changes each deleted the other's file, so the recorded avatar 404'd.
  it("keeps the recorded avatar readable when uploads overlap", async () => {
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    const avatars = yieldingAvatarFiles();
    const identity = createEmployeeIdentityService({ store: fx.store, avatars, platform: null, log: () => undefined });
    await Promise.all([identity.uploadAvatar("emp_ada000001", PNG), identity.uploadAvatar("emp_ada000001", WEBP)]);
    const row = (await fx.store.getEmployee("emp_ada000001"))!;
    expect(await identity.readAvatar(row)).not.toBeNull();
    expect(avatars.files.size).toBe(1);
  });

  // Fault detected: uploads queued behind a slow platform copy for one employee were unbounded, each holding its image bytes.
  it("refuses avatar changes beyond the per-employee queue limit while earlier ones wait", async () => {
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const platform = {
      putAvatar: async () => { await blocked; return { ok: false as const }; },
      deleteAvatar: async () => true,
    };
    const identity = createEmployeeIdentityService({ store: fx.store, avatars: yieldingAvatarFiles(), platform: platform as never, log: () => undefined });
    const accepted = Array.from({ length: AVATAR_PENDING_PER_EMPLOYEE_MAX }, () => identity.uploadAvatar("emp_ada000001", PNG));
    await expect(identity.uploadAvatar("emp_ada000001", PNG)).rejects.toMatchObject({ code: "rate_limited" });
    await expect(identity.removeAvatar("emp_ada000001")).rejects.toMatchObject({ code: "rate_limited" });
    release();
    await Promise.all(accepted);
    await expect(identity.uploadAvatar("emp_ada000001", PNG)).resolves.toMatchObject({ id: "emp_ada000001" });
  });

  // Fault detected: a GET that read the row before an upload finished served the new image under the old ETag,
  // or a 404 when the upload changed the image type.
  it("serves the stored image with its own ETag when an upload lands between the row read and the file read", async () => {
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    const identity = createEmployeeIdentityService({ store: fx.store, avatars: yieldingAvatarFiles(), platform: null, log: () => undefined });
    await identity.uploadAvatar("emp_ada000001", PNG);
    const stale = (await fx.store.getEmployee("emp_ada000001"))!;
    await identity.uploadAvatar("emp_ada000001", PNG_2);
    expect(await identity.readAvatar(stale)).toEqual({ bytes: Buffer.from(PNG_2), type: "png", etag: avatarEtag(PNG_2) });
    await identity.uploadAvatar("emp_ada000001", WEBP);
    expect(await identity.readAvatar(stale)).toEqual({ bytes: Buffer.from(WEBP), type: "webp", etag: avatarEtag(WEBP) });
  });

  // Fault detected: a saved name with characters Slack's persona field refuses made every post fail permanently.
  it("cleans the Slack display name so the platform accepts the post", async () => {
    const roleVersion = (await fx.registry.getRole("engineer"))!.version;
    await fx.store.createEmployee({
      id: "emp_ada000001", name: "Ada <Engineer>\tOne", runtimeSlot: "ada", local: false, accessSource: "own_login", status: "ready",
      roles: [{ roleId: "engineer", roleVersion }],
    });
    await fx.store.createEmployee({
      id: "emp_bad000001", name: "<>", runtimeSlot: "bad", local: false, accessSource: "own_login", status: "ready",
      roles: [{ roleId: "engineer", roleVersion }],
    });
    const identity = createEmployeeIdentityService({ store: fx.store, avatars: yieldingAvatarFiles(), platform: null, log: () => undefined });
    const persona = await identity.persona("emp_ada000001");
    expect(persona).toEqual({ username: "Ada Engineer One" });
    expect(FactorySlackPostRequestSchema.safeParse({
      clientMessageId: "msg-0000000001", channel: "C0123456789", text: "hi", username: persona!.username,
    }).success).toBe(true);
    // Nothing printable is left: keep the bot identity rather than send a name Slack refuses.
    expect(await identity.persona("emp_bad000001")).toBeNull();
  });
});
