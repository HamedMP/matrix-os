import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const targets = new Set([
  "x86_64-unknown-linux-musl",
  "aarch64-unknown-linux-musl",
  "armv7-unknown-linux-musleabihf",
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
]);
const maxBytes = 32 * 1024 * 1024;

function assetName(version, target, source) {
  if (typeof version !== "string" || version.length > 64 ||
      !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*)?$/.test(version) ||
      !targets.has(target) || !/^[a-f0-9]{40}$/.test(source)) {
    throw new Error("Invalid Matrix Node artifact identity");
  }
  return `matrix-node-${version}-${target}`;
}

async function readBounded(path, limit) {
  const info = await stat(path);
  if (!info.isFile() || info.size === 0 || info.size > limit) {
    throw new Error("Invalid Matrix Node artifact size");
  }
  return readFile(path);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writeAtomic(path, bytes, mode) {
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, bytes, { flag: "wx", mode });
  try {
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function produce(binary, output, version, target, source) {
  const asset = assetName(version, target, source);
  const bytes = await readBounded(binary, maxBytes);
  const digest = sha256(bytes);
  const receipt = { version, target, source, size: bytes.length, sha256: digest };
  await mkdir(output, { recursive: true });
  await writeAtomic(join(output, asset), bytes, 0o755);
  await writeAtomic(join(output, `${asset}.sha256`), `${digest}  ${asset}\n`, 0o644);
  await writeAtomic(join(output, "matrix-node.json"), JSON.stringify(receipt) + "\n", 0o644);
}

async function bundle(input, output, target, source) {
  const metadata = await readBounded(join(input, "matrix-node.json"), 4096);
  const receipt = JSON.parse(metadata);
  const asset = assetName(receipt.version, target, source);
  if (receipt.target !== target || receipt.source !== source) {
    throw new Error("Matrix Node artifact came from a different target or source");
  }
  const bytes = await readBounded(join(input, asset), maxBytes);
  if (receipt.size !== bytes.length || receipt.sha256 !== sha256(bytes)) {
    throw new Error("Matrix Node artifact checksum mismatch");
  }
  await mkdir(output, { recursive: true });
  await writeAtomic(join(output, "matrix-node"), bytes, 0o755);
  await writeAtomic(join(output, "matrix-node.json"), metadata, 0o644);
}

const [command, ...args] = process.argv.slice(2);
if (command === "produce" && args.length === 5) await produce(...args);
else if (command === "bundle" && args.length === 4) await bundle(...args);
else throw new Error("Usage: stage-matrix-node.mjs produce|bundle ...");
