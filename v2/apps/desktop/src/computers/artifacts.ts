import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, chmod, constants, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

export type Platform = { readonly triple: string; readonly engine: string; readonly os: string; readonly arch: string };

export type ArtifactRoots = {
  readonly packaged: boolean;
  readonly appDir: string;
  readonly resourcesPath: string;
  readonly cacheDir: string;
  readonly env: NodeJS.ProcessEnv;
};

const platforms: Record<string, Platform> = {
  "Linux x86_64": { triple: "x86_64-unknown-linux-gnu", engine: "linux-x64", os: "Linux", arch: "x64" },
  "Linux aarch64": { triple: "aarch64-unknown-linux-gnu", engine: "linux-arm64", os: "Linux", arch: "arm64" },
  "Darwin arm64": { triple: "aarch64-apple-darwin", engine: "darwin-arm64", os: "macOS", arch: "arm64" },
  "Darwin x86_64": { triple: "x86_64-apple-darwin", engine: "darwin-x64", os: "macOS", arch: "x64" },
};

export const platformOf = (uname: string): Platform | null => platforms[uname.trim()] ?? null;

const localKey = `${process.platform === "darwin" ? "Darwin" : "Linux"} ${process.arch === "arm64" ? (process.platform === "darwin" ? "arm64" : "aarch64") : "x86_64"}`;

const Pins = z.object({
  name: z.string().regex(/^[a-z-]{1,32}$/),
  version: z.string().max(32),
  targets: z.record(
    z.string(),
    z.object({
      url: z.url().startsWith("https://"),
      sha256: z.string().length(64),
      binarySha256: z.string().length(64),
    }),
  ),
});

const exists = async (file: string) => {
  try {
    await access(file, constants.R_OK);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "EACCES")) return false;
    throw error;
  }
};

export const sha256 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });

const envKey = (prefix: string, triple: string) => `${prefix}_${triple.toUpperCase().replaceAll("-", "_")}`;

const v2Root = (roots: ArtifactRoots) => path.resolve(roots.appDir, "../../..");

const first = async (candidates: readonly (string | undefined)[]) => {
  for (const candidate of candidates)
    if (candidate && path.isAbsolute(candidate) && (await exists(candidate))) return candidate;
  return null;
};

export const findCore = (roots: ArtifactRoots, platform: Platform) => {
  const same = platformOf(localKey)?.triple === platform.triple;
  if (roots.packaged) return first([same ? path.join(roots.resourcesPath, "engine", "matrix-core") : undefined]);
  const target = path.join(v2Root(roots), "target");
  return first([
    roots.env[envKey("MATRIX_CORE_BIN", platform.triple)],
    path.join(target, platform.triple, "release", "matrix-core"),
    path.join(target, platform.triple, "debug", "matrix-core"),
    same ? path.join(target, "debug", "matrix-core") : undefined,
    same ? path.join(target, "release", "matrix-core") : undefined,
  ]);
};

const loadPins = async (roots: ArtifactRoots) => {
  const file = roots.packaged
    ? path.join(roots.resourcesPath, "engine", "pins.json")
    : path.join(v2Root(roots), "engine", "pins.json");
  if (!(await exists(file))) return null;
  return Pins.parse(JSON.parse(await readFile(file, "utf8")));
};

export const readPinName = async (roots: ArtifactRoots) => (await loadPins(roots))?.name ?? null;

const run = (command: string, args: readonly string[], cwd: string) =>
  new Promise<void>((resolve, reject) => {
    execFile(command, args, { cwd, timeout: 60_000, env: {} }, (error) => (error ? reject(error) : resolve()));
  });

const download = async (url: string, expected: string, file: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000), redirect: "follow" });
  if (!response.ok) throw new Error(`engine download failed (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > 64 * 1024 * 1024) throw new Error("engine download too large");
  if (createHash("sha256").update(bytes).digest("hex") !== expected)
    throw new Error("engine download checksum mismatch");
  await writeFile(file, bytes, { mode: 0o600 });
};

export type Engine = { readonly file: string; readonly name: string };

export const findEngine = async (roots: ArtifactRoots, platform: Platform): Promise<Engine | null> => {
  const pins = await loadPins(roots);
  const target = pins?.targets[platform.engine];
  if (!pins || !target) return null;
  const same = platformOf(localKey)?.engine === platform.engine;
  const cached = path.join(roots.cacheDir, target.binarySha256);
  const found = await first([
    roots.packaged ? undefined : roots.env[envKey("MATRIX_ENGINE_BIN", platform.triple)],
    roots.packaged && same ? path.join(roots.resourcesPath, "engine", pins.name) : undefined,
    roots.packaged ? undefined : path.join(v2Root(roots), "target", "engine", target.binarySha256),
    roots.packaged ? undefined : path.join(v2Root(roots), ".cache", "engine", target.binarySha256),
    cached,
  ]);
  if (found) {
    if ((await sha256(found)) !== target.binarySha256) throw new Error("engine checksum mismatch");
    return { file: found, name: pins.name };
  }
  await mkdir(roots.cacheDir, { recursive: true, mode: 0o700 });
  const work = await mkdtemp(path.join(roots.cacheDir, "fetch-"));
  try {
    await download(target.url, target.sha256, path.join(work, "archive"));
    await run("/usr/bin/tar", ["-xzf", "archive", "--", pins.name], work);
    const binary = path.join(work, pins.name);
    if ((await sha256(binary)) !== target.binarySha256) throw new Error("engine checksum mismatch");
    await chmod(binary, 0o700);
    await rename(binary, cached);
    return { file: cached, name: pins.name };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
};
