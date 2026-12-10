import { chmod, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readNativeHarnessHomes } from "../../packages/gateway/src/lifecycle/native-harness-homes.js";

it("accepts only the process owner's verified OS home and private supervised alternative", async () => {
  const root = await mkdtemp(join(tmpdir(), "ws15-native-harness-homes-"));
  try {
    const native = join(root, "os-home");
    const managed = join(native, "node-state", "harness-home");
    const inherited = join(root, "ambient-home");
    await mkdir(native, { mode: 0o700 });
    await mkdir(managed, { recursive: true, mode: 0o700 });
    await mkdir(inherited, { mode: 0o700 });
    const account = { uid: process.geteuid!(), homedir: native };
    const env = {
      HOME: inherited, MATRIX_NATIVE_HARNESS_HOME: native, MATRIX_MANAGED_HARNESS_HOME: managed,
    };
    expect(await readNativeHarnessHomes(env, () => account)).toEqual({ native, managed });
    expect(await readNativeHarnessHomes({ HOME: native }, () => account)).toBeNull();
    expect(await readNativeHarnessHomes(env, () => ({ ...account, uid: 0 }))).toBeNull();
    expect(await readNativeHarnessHomes({ ...env, MATRIX_NATIVE_HARNESS_HOME: inherited }, () => account)).toBeNull();
    expect(await readNativeHarnessHomes({ ...env, MATRIX_MANAGED_HARNESS_HOME: native }, () => account)).toBeNull();
    await chmod(managed, 0o750);
    expect(await readNativeHarnessHomes(env, () => account)).toBeNull();
    const link = join(native, "managed-link");
    await chmod(managed, 0o700);
    await symlink(managed, link);
    expect(await readNativeHarnessHomes({ ...env, MATRIX_MANAGED_HARNESS_HOME: link }, () => account)).toBeNull();
  } finally { await rm(root, { recursive: true, force: true }); }
});
