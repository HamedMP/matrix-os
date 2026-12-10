#!/usr/bin/env node
// Writes home/.shipped-icons.json: for every OS icon in home/system/icons/, the
// sha256 of each version Matrix has shipped (all git history plus the working
// tree). Template sync replaces an icon in an existing home only while the home
// copy still matches one of these hashes, so user-replaced icons stay untouched.
// Rerun after adding or changing any icon:
//   node scripts/generate-shipped-icons-manifest.mjs
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const iconsRel = "home/system/icons";
const manifestPath = join(root, "home", ".shipped-icons.json");
const safeIconName = /^[a-z0-9][a-z0-9-]{0,63}\.(png|svg)$/;
const sha256Hex = /^[a-f0-9]{64}$/;
const maxBuffer = 512 * 1024 * 1024;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer });

if (git(["rev-parse", "--is-shallow-repository"]).trim() === "true") {
  console.error("generate-shipped-icons-manifest: shallow clone; fetch full history first (git fetch --unshallow)");
  process.exit(1);
}

const names = readdirSync(join(root, iconsRel))
  .filter((name) => safeIconName.test(name) && lstatSync(join(root, iconsRel, name)).isFile())
  .sort();
const shipped = new Map(names.map((name) => [name, new Set([sha256(readFileSync(join(root, iconsRel, name)))])]));

// Never forget a hash an earlier run recorded (e.g. from history this clone lacks).
if (existsSync(manifestPath)) {
  const previous = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const [name, hashes] of Object.entries(previous.icons ?? {})) {
    if (!shipped.has(name) || !Array.isArray(hashes)) continue;
    for (const hash of hashes) if (typeof hash === "string" && sha256Hex.test(hash)) shipped.get(name).add(hash);
  }
}

// Every blob that ever sat at home/system/icons/<name>, merges included.
const blobNames = new Map();
const log = git(["log", "-m", "--raw", "--no-abbrev", "--no-renames", "--format=", "--", iconsRel]);
for (const line of log.split("\n")) {
  const match = /^:\d{6} \d{6} ([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [A-Z]\d*\t(.+)$/.exec(line);
  if (!match || !match[3].startsWith(`${iconsRel}/`)) continue;
  const name = match[3].slice(iconsRel.length + 1);
  if (!shipped.has(name)) continue;
  for (const blob of [match[1], match[2]]) {
    if (/^0+$/.test(blob)) continue;
    if (!blobNames.has(blob)) blobNames.set(blob, new Set());
    blobNames.get(blob).add(name);
  }
}

const blobs = [...blobNames.keys()];
if (blobs.length > 0) {
  const batch = spawnSync("git", ["cat-file", "--batch"], { cwd: root, input: `${blobs.join("\n")}\n`, maxBuffer });
  if (batch.status !== 0) throw new Error(`git cat-file failed: ${batch.stderr}`);
  const out = batch.stdout;
  let offset = 0;
  for (const blob of blobs) {
    const headerEnd = out.indexOf(0x0a, offset);
    const [id, type, size] = out.subarray(offset, headerEnd).toString("utf8").split(" ");
    if (id !== blob || type !== "blob") throw new Error(`unexpected git cat-file header for ${blob}`);
    const start = headerEnd + 1;
    const end = start + Number(size);
    const hash = sha256(out.subarray(start, end));
    for (const name of blobNames.get(blob)) shipped.get(name).add(hash);
    offset = end + 1;
  }
}

const icons = Object.fromEntries(names.map((name) => [name, [...shipped.get(name)].sort()]));
const manifest = { version: 1, generatedBy: "scripts/generate-shipped-icons-manifest.mjs", icons };
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
const total = Object.values(icons).reduce((sum, hashes) => sum + hashes.length, 0);
console.log(`Wrote ${manifestPath}: ${names.length} icons, ${total} shipped hashes`);
