import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM build script without declarations
import { hostHerdrCoreArch, resolveHostHerdrCoreArtifact } from "../../scripts/host-bundle/herdr-core-artifact.mjs";
// @ts-expect-error plain ESM build script without declarations
import { readHerdrCoreManifest } from "../../scripts/release/fetch-herdr-core.mjs";
// @ts-expect-error plain ESM smoke script without declarations
import { smokeHerdrCore } from "../../scripts/smoke-herdr-core.mjs";
import { PINNED_HC_VERSION, realHcOrSkip } from "./helpers/real-hc.js";

describe("pinned herdr-core host artifact", () => {
  it("resolves the pinned linux-x64 artifact", async () => {
    await expect(resolveHostHerdrCoreArtifact("x86_64")).resolves.toEqual({
      version: "0.1.23",
      platform: "linux",
      arch: "x64",
      url: "https://releases.herdr.dev/core/0.1.23/herdr-core-linux-x86_64.tar.gz",
      sha256: "c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d",
    });
    await expect(resolveHostHerdrCoreArtifact("aarch64")).resolves.toMatchObject({ arch: "arm64" });
  });

  it("rejects an unknown arch and a manifest without sha256", async () => {
    expect(() => hostHerdrCoreArch("riscv64")).toThrow(/no pinned herdr-core build/);
    const dir = await mkdtemp(join(tmpdir(), "hcm-"));
    try {
      const manifest = JSON.parse(await readFile(join(process.cwd(), "desktop/herdr-core.json"), "utf8"));
      delete manifest.targets["linux-x64"].sha256;
      await writeFile(join(dir, "m.json"), JSON.stringify(manifest));
      await expect(readHerdrCoreManifest(join(dir, "m.json"))).rejects.toThrow(/SHA-256/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("matrix-herdr-core user unit", () => {
  it("unit runs hc serve in matrix-terminal.slice with Restart=always", async () => {
    const unit = await readFile(join(process.cwd(), "distro/customer-vps/systemd-user/matrix-herdr-core.service"), "utf8");
    const lines = new Set(unit.split("\n").map((line) => line.trim()));
    expect(lines).toContain("ExecStart=/opt/matrix/bin/hc serve");
    expect(lines).toContain("Slice=matrix-terminal.slice");
    expect(lines).toContain("Restart=always");
    expect(lines).toContain("Environment=HC_SESSION=matrix");
    // Holders are herdr-core's own units; the core must not take programs down with it.
    expect(lines).toContain("KillMode=process");
  });
});

describe("host bundle wiring", () => {
  it("stages, verifies and smoke-tests hc before packaging", async () => {
    const script = await readFile(join(process.cwd(), "scripts/build-host-bundle.sh"), "utf8");
    const stage = script.indexOf("scripts/host-bundle/herdr-core-artifact.mjs");
    const smoke = script.indexOf("scripts/smoke-herdr-core.mjs");
    const pack = script.indexOf('tar -C "$STAGE_DIR" -czf');
    expect(stage).toBeGreaterThan(0);
    expect(smoke).toBeGreaterThan(stage);
    expect(pack).toBeGreaterThan(smoke);
    expect(script).toContain('"$STAGE_DIR/bin/HERDR_CORE_VERSION"');
  });
});

const { hc, skip } = realHcOrSkip();
describe.skipIf(skip)("bundle smoke on a real core", () => {
  it("runs, reads and kills a terminal with the staged binary", async () => {
    await expect(smokeHerdrCore(hc!, PINNED_HC_VERSION)).resolves.toMatchObject({ version: PINNED_HC_VERSION });
  }, 60_000);

  it("fails on a version other than the pinned one", async () => {
    await expect(smokeHerdrCore(hc!, "0.0.1")).rejects.toThrow(/expected 0\.0\.1/);
  });
});
