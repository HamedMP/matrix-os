import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = join(process.cwd(), "distro/customer-vps/host-bin/matrix-connect-setup");

describe("matrix-connect-setup", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "connect-setup-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function setup(options: { connected?: boolean; args?: string[]; installExit?: number; connectExit?: number } = {}) {
    const calls = join(dir, "calls");
    const stub = async (name: string, exit: number) => {
      const path = join(dir, name);
      await writeFile(path, `#!/bin/sh\necho "${name} $*" >>'${calls}'\necho "${name} output"\nexit ${exit}\n`);
      await chmod(path, 0o755);
      return path;
    };
    const machineEnv = join(dir, "owned-machine.env");
    if (options.connected) await writeFile(machineEnv, "MATRIX_HANDLE=alice\n");
    const result = spawnSync("bash", [script, ...(options.args ?? ["--platform", "https://platform.example.com"])], {
      encoding: "utf8",
      env: {
        ...process.env,
        MATRIX_CONNECT_MACHINE_ENV: machineEnv,
        MATRIX_CONNECT_INSTALLER: await stub("installer", options.installExit ?? 0),
        MATRIX_CONNECT_WRAPPER: await stub("connect", options.connectExit ?? 0),
        MATRIX_INSTALL_LOG: join(dir, "install.log"),
      },
    });
    return { ...result, calls: existsSync(calls) ? (await readFile(calls, "utf8")).trim().split("\n").map((line) => line.trim()) : [] };
  }

  it("installs the connector, then enrolls with the chosen platform and shows the approval prompt", async () => {
    const result = await setup();
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual(["installer", "connect enroll --platform https://platform.example.com"]);
    expect(result.stdout).toContain("connect output");
    expect(result.stdout).toContain("Connected to your Matrix account");
  });

  it("reinstalls the connector and keeps the account connection on a connected computer", async () => {
    const result = await setup({ connected: true });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual(["installer", "connect refresh"]);
  });

  it("leaves the install usable when enrollment is not approved or Matrix is unreachable", async () => {
    const expired = await setup({ connectExit: 2 });
    expect(expired.status).toBe(0);
    expect(expired.stderr).toContain("this computer was not connected before the code expired; run: sudo matrix-connect enroll");
    const offline = await setup({ connectExit: 3 });
    expect(offline.status).toBe(0);
    expect(offline.stderr).toContain("could not reach Matrix; run later: sudo matrix-connect enroll");
  });

  it("fails when the connector cannot be installed or an existing connection cannot be refreshed", async () => {
    const install = await setup({ installExit: 1 });
    expect(install.status).not.toBe(0);
    expect(install.calls).toEqual(["installer"]);
    expect((await setup({ connected: true, connectExit: 1 })).status).not.toBe(0);
  });

  it("requires a platform origin", async () => {
    const result = await setup({ args: [] });
    expect(result.status).not.toBe(0);
    expect(result.calls).toEqual([]);
  });
});
