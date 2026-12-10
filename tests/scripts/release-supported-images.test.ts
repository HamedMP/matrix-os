import { execSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// ENG-695: bundles built from this tree declare the clean base images they
// support, and both publishers forward that declaration to the platform.

const version = "v2026.12.03-1";
const bash = execSync("command -v bash", { encoding: "utf8" }).trim();
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "matrix-release-images-"));
  directories.push(directory);
  return directory;
}

async function distDir(manifestExtra: Record<string, unknown>): Promise<string> {
  const directory = await scratch();
  await writeFile(join(directory, "matrix-host-bundle.tar.gz"), "bundle-bytes");
  await writeFile(join(directory, "incremental-manifest.json"), JSON.stringify({ requiresFullBundle: true, files: [] }));
  await writeFile(join(directory, "manifest.json"), JSON.stringify({
    gitCommit: "abcdef0123456789abcdef0123456789abcdef01",
    gitRef: "main",
    buildTime: "2026-12-03T00:00:00Z",
    ...manifestExtra,
  }));
  return directory;
}

function registrationBody(output: string, marker: string): Record<string, unknown> {
  const index = output.indexOf(marker);
  if (index === -1) throw new Error(`no registration body in output:\n${output}`);
  return JSON.parse(output.slice(index + marker.length).trim()) as Record<string, unknown>;
}

const publishEnv = (dist: string, path: string) => ({
  PATH: path,
  HOME: process.env.HOME ?? "/tmp",
  HOST_BUNDLE_DIST_DIR: dist,
  AWS_ACCESS_KEY_ID: "test-access-key",
  AWS_SECRET_ACCESS_KEY: "test-secret-key",
  R2_ENDPOINT: "https://r2.test",
});
const both = ["ubuntu-24.04", "ubuntu-26.04"];

describe("host bundle supported base images", () => {
  it("declares Ubuntu 24.04 and 26.04 in release.json", async () => {
    const dist = await scratch();
    const result = spawnSync(process.execPath, ["scripts/host-bundle-release.mjs", "write-release"], {
      encoding: "utf8",
      env: { ...process.env, HOST_BUNDLE_DIST_DIR: dist, HOST_BUNDLE_VERSION: version },
    });
    expect(result.status, result.stderr).toBe(0);
    const release = JSON.parse(await readFile(join(dist, "release.json"), "utf8"));
    expect(release.supportedImages).toEqual(both);
  });

  it("forwards the declaration through the aws publisher path", async () => {
    const dist = await distDir({ supportedImages: both });
    const bin = await scratch();
    await writeFile(join(bin, "aws"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "aws"), 0o755);
    const result = spawnSync(bash, ["scripts/publish-release.sh", version, "--channel", "none", "--dry-run"], {
      encoding: "utf8",
      env: publishEnv(dist, `${bin}:${process.env.PATH}`),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(registrationBody(result.stdout, "Would register release in platform DB:"))
      .toMatchObject({ supportedImages: both });
  });

  it("omits the declaration on the aws path for a bundle that predates it", async () => {
    const dist = await distDir({});
    const bin = await scratch();
    await writeFile(join(bin, "aws"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "aws"), 0o755);
    const result = spawnSync(bash, ["scripts/publish-release.sh", version, "--channel", "none", "--dry-run"], {
      encoding: "utf8",
      env: publishEnv(dist, `${bin}:${process.env.PATH}`),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(registrationBody(result.stdout, "Would register release in platform DB:"))
      .not.toHaveProperty("supportedImages");
  });

  it("forwards the declaration through the Node publisher when aws is missing", async () => {
    const dist = await distDir({ supportedImages: both });
    const bin = await scratch();
    await mkdir(bin, { recursive: true });
    await symlink(execSync("command -v dirname", { encoding: "utf8" }).trim(), join(bin, "dirname"));
    await symlink(process.execPath, join(bin, "node"));
    const result = spawnSync(bash, ["scripts/publish-release.sh", version, "--channel", "none", "--dry-run"], {
      encoding: "utf8",
      env: publishEnv(dist, bin),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(registrationBody(result.stdout, "Would register release:")).toMatchObject({ supportedImages: both });
  });

  it("omits the declaration on the Node path for a bundle that predates it", async () => {
    const dist = await distDir({});
    const result = spawnSync(process.execPath, ["scripts/publish-release-r2.mjs", version, "--channel", "none", "--dry-run"], {
      encoding: "utf8",
      env: publishEnv(dist, process.env.PATH ?? ""),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(registrationBody(result.stdout, "Would register release:")).not.toHaveProperty("supportedImages");
  });
});
