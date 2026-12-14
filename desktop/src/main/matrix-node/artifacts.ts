import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const digestPattern = /^[a-f0-9]{64}$/;
const binaryPattern = /^matrix-node-([a-f0-9]{64})$/;

async function readFileBounded(path: string, limit: number): Promise<Buffer> {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size === 0 || info.size > limit) throw new Error("Invalid Matrix Node file");
    return await file.readFile();
  } finally {
    await file.close();
  }
}

const checksum = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const binaryLimit = 32 * 1024 * 1024;
const platformTarget = (platform: NodeJS.Platform, arch: string) => {
  const cpu = arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : null;
  if (!cpu || (platform !== "darwin" && platform !== "linux")) throw new Error("Unsupported Matrix Node target");
  return `${cpu}-${platform === "darwin" ? "apple-darwin" : "unknown-linux-musl"}`;
};

export async function desktopMatrixNodeSigner(appPath: string) {
  const options = { timeout: 12_000, maxBuffer: 128 * 1024 };
  await execute("/usr/bin/codesign", ["--verify", "--strict", appPath], options);
  const description = await execute("/usr/bin/codesign", ["-dv", "--verbose=4", appPath], options);
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(description.stderr)?.[1];
  if (!team) throw new Error("Matrix OS does not have a trusted app signature");
  const requirement = `=anchor apple generic and certificate leaf[subject.OU] = "${team}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`;
  return async (binary: string) => {
    await execute("/usr/bin/codesign", ["--verify", "--strict", "-R", requirement, binary], options);
  };
}

async function writeAtomic(dir: string, target: string, data: Buffer | string, mode: number) {
  const temp = join(dir, `.stage-${randomUUID()}`);
  try {
    await writeFile(temp, data, { mode, flag: "wx" });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function stageDesktopMatrixNode(options: {
  resources: string;
  store: string;
  platform: NodeJS.Platform;
  arch: string;
  verifyMac?: (binary: string) => Promise<void>;
}) {
  const { resources, store, platform, arch, verifyMac } = options;
  const target = platformTarget(platform, arch);
  const packaged = join(resources, "matrix-node", "matrix-node");
  const receipt = JSON.parse((await readFileBounded(join(resources, "matrix-node", "matrix-node.json"), 4096)).toString("utf8"));
  if (receipt.target !== target || !digestPattern.test(receipt.sha256)) {
    throw new Error("Wrong Matrix Node resource target");
  }
  const bytes = await readFileBounded(packaged, binaryLimit);
  const digest = checksum(bytes);
  if (platform === "darwin") {
    if (!verifyMac) throw new Error("Matrix Node requires a signed Desktop app");
    await verifyMac(packaged);
  } else if (digest !== receipt.sha256 || bytes.length !== receipt.size) {
    throw new Error("Matrix Node resource checksum mismatch");
  }

  await mkdir(store, { mode: 0o700, recursive: true });
  const dir = await lstat(store);
  if (!dir.isDirectory() || (dir.mode & 0o077) !== 0 || dir.uid !== process.getuid?.()) {
    throw new Error("Matrix Node data directory is not private");
  }
  const current = join(store, `matrix-node-${digest}`);
  await writeAtomic(store, current, bytes, 0o700);
  await verifyMac?.(current);
  const marker = join(store, "active");
  const activation = await readActivation(marker);
  let previous: string | undefined;
  for (const priorDigest of [activation?.active, activation?.previous]) {
    if (!priorDigest || priorDigest === digest) continue;
    const candidate = join(store, `matrix-node-${priorDigest}`);
    try {
      if (checksum(await readFileBounded(candidate, binaryLimit)) === priorDigest) {
        await verifyMac?.(candidate);
        previous = candidate;
        break;
      }
    } catch (error) {
      console.warn("[matrix-node] previous version unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }
  return {
    current,
    previous,
    async activated(path: string) {
      if (path !== current && path !== previous) throw new Error("Invalid Matrix Node activation");
      const active = basename(path).slice("matrix-node-".length);
      // Keep the earlier good build across relaunches. After rollback, the
      // candidate that failed is still staged but is no longer a fallback.
      const prior = path === current && previous ? basename(previous).slice("matrix-node-".length) : undefined;
      await writeAtomic(store, marker, JSON.stringify({ active, previous: prior }), 0o600);
      const artifacts = await readdir(store);
      for (const artifact of artifacts) {
        if (!binaryPattern.test(artifact) || artifact === basename(current) || (previous && artifact === basename(previous))) continue;
        await rm(join(store, artifact), { force: true });
      }
    },
  };
}

async function readActivation(marker: string): Promise<{ active: string; previous?: string } | undefined> {
  let contents: string;
  try {
    contents = (await readFileBounded(marker, 512)).toString("utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (digestPattern.test(contents)) return { active: contents };
  const receipt: unknown = JSON.parse(contents);
  if (!receipt || typeof receipt !== "object" || !("active" in receipt) ||
      typeof receipt.active !== "string" || !digestPattern.test(receipt.active)) {
    throw new Error("Invalid Matrix Node activation receipt");
  }
  const previous = "previous" in receipt ? receipt.previous : undefined;
  if (previous !== undefined && (typeof previous !== "string" || !digestPattern.test(previous))) {
    throw new Error("Invalid Matrix Node rollback digest");
  }
  return { active: receipt.active, previous };
}
