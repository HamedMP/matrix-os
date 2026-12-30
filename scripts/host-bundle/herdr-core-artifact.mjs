#!/usr/bin/env node
// The pinned herdr-core (`hc`) for the customer VPS host bundle (spec 2772 A1).
// Version, URLs and checksums come only from desktop/herdr-core.json, through
// the same verified fetcher the Electron build uses; nothing unpinned is run.
//
// usage: herdr-core-artifact.mjs <uname-arch> <out-dir>
import { pathToFileURL } from "node:url";
import { fetchHerdrCore, herdrCoreTarget, readHerdrCoreManifest } from "../release/fetch-herdr-core.mjs";

const ARCH_ALIASES = new Map([
  ["x86_64", "x64"], ["amd64", "x64"], ["x64", "x64"],
  ["aarch64", "arm64"], ["arm64", "arm64"],
]);

/** Linux host arch (as `uname -m` prints it) to the pinned manifest target. */
export function hostHerdrCoreArch(unameArch) {
  const arch = ARCH_ALIASES.get(String(unameArch).trim());
  if (!arch) throw new Error(`no pinned herdr-core build for linux-${unameArch}`);
  return arch;
}

export async function resolveHostHerdrCoreArtifact(unameArch, manifest) {
  const pinned = manifest ?? await readHerdrCoreManifest();
  const arch = hostHerdrCoreArch(unameArch);
  const target = herdrCoreTarget(pinned, "linux", arch);
  return { version: pinned.version, platform: "linux", arch, url: target.url, sha256: target.sha256 };
}

export async function stageHostHerdrCore({ unameArch, outDir, manifest, fetchImpl }) {
  const pinned = manifest ?? await readHerdrCoreManifest();
  const artifact = await resolveHostHerdrCoreArtifact(unameArch, pinned);
  const binary = await fetchHerdrCore({ platform: "linux", arch: artifact.arch, outDir, manifest: pinned, ...(fetchImpl ? { fetchImpl } : {}) });
  return { ...artifact, binary };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [unameArch, outDir] = process.argv.slice(2);
  if (!unameArch || !outDir) {
    console.error("usage: herdr-core-artifact.mjs <uname-arch> <out-dir>");
    process.exit(2);
  }
  const staged = await stageHostHerdrCore({ unameArch, outDir });
  console.log(staged.version);
}
