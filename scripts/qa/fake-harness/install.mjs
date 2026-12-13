#!/usr/bin/env node
// Installs the QA-only fake Chat harnesses into the QA runtime's OWN agent prefix: by default the
// #24e pair, codex (source) and pi (destination); `--harness claude,pi` installs the documented
// Claude-source fallback instead. qa-env runs this; nothing else should. See README.md.
//
//   node scripts/qa/fake-harness/install.mjs install --prefix <qa-node-prefix> \
//     --home <qa-home>=<runtime-slot> [--home <qa-home-2>=<slot>] [--harness codex,pi]
//   node scripts/qa/fake-harness/install.mjs uninstall --prefix <qa-node-prefix> [--purge-receipts --home <qa-home>=<slot>]
//   node scripts/qa/fake-harness/install.mjs status --prefix <qa-node-prefix>
//
// Refuses: a shared or global prefix (/, /usr, /usr/local, /opt/matrix/runtime/node, $HOME,
// $HOME/.local, the running Node's own prefix, any prefix holding npm itself); a home whose
// system/handle.json does not name the QA handle; and overwriting any bin entry it did not write.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { IDENTITY_FILE, INSTALL_DIRECTORY, QA_HANDLE } from "./qa-guard.mjs";
import { RECEIPT_DIRECTORY } from "./qa-receipt.mjs";

const SOURCE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const HARNESSES = ["claude", "codex", "pi"];
const DEFAULT_HARNESSES = ["codex", "pi"];
const RUNTIME_FILES = ["qa-guard.mjs", "qa-receipt.mjs", "claude.mjs", "codex.mjs", "pi.mjs"];
const MARKER = "# matrix-qa-fake-harness v1";

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

function parseArguments(argv) {
  const [command, ...rest] = argv;
  const options = { command, homes: [], harnesses: DEFAULT_HARNESSES, purgeReceipts: false };
  for (let index = 0; index < rest.length; index += 1) {
    const name = rest[index];
    if (name === "--purge-receipts") { options.purgeReceipts = true; continue; }
    const value = rest[index + 1];
    if (value === undefined) throw new UsageError(`${name} needs a value`);
    index += 1;
    if (name === "--prefix") options.prefix = value;
    else if (name === "--home") {
      const separator = value.lastIndexOf("=");
      if (separator < 1) throw new UsageError("--home takes <path>=<runtime-slot>");
      options.homes.push({ path: value.slice(0, separator), slot: value.slice(separator + 1) });
    } else if (name === "--harness") {
      options.harnesses = value.split(",").filter(Boolean);
      if (options.harnesses.length === 0 || options.harnesses.some((harness) => !HARNESSES.includes(harness))) {
        throw new UsageError("--harness takes a comma list of claude, codex and pi");
      }
    } else throw new UsageError(`unknown option ${name}`);
  }
  if (!["install", "uninstall", "status"].includes(command)) throw new UsageError("command must be install, uninstall or status");
  if (!options.prefix) throw new UsageError("--prefix is required");
  return options;
}

function realDirectory(path, what) {
  const resolved = realpathSync(path);
  if (!lstatSync(resolved).isDirectory()) throw new UsageError(`${what} is not a directory`);
  return resolved;
}

/** The QA runtime's own prefix: never a shared, system or global Node prefix. */
function qaPrefix(path) {
  const prefix = realDirectory(path, "--prefix");
  const user = homedir();
  const shared = new Set(["/", "/usr", "/usr/local", "/opt/matrix/runtime/node", user, join(user, ".local"),
    dirname(dirname(realpathSync(process.execPath)))].map((candidate) => existsSync(candidate) ? realpathSync(candidate) : candidate));
  if (shared.has(prefix) || existsSync(join(prefix, "lib", "node_modules", "npm"))) {
    throw new UsageError("refusing a shared or global prefix: install only into the QA runtime's own agent prefix (MATRIX_NODE_PREFIX of the QA gateway)");
  }
  return prefix;
}

function qaHome(entry) {
  const path = realDirectory(entry.path, "--home");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.slot)) throw new UsageError("runtime slot is invalid");
  let handle;
  try {
    handle = JSON.parse(readFileSync(join(path, "system", "handle.json"), "utf8")).handle;
  } catch (error) {
    throw new UsageError(`${path} has no readable system/handle.json (${error instanceof Error ? error.name : "Error"})`);
  }
  if (handle !== QA_HANDLE) throw new UsageError(`${path} is not a QA home: its handle is not ${QA_HANDLE}`);
  return { path, slot: entry.slot };
}

function ownsBinEntry(path) {
  if (!existsSync(path) && !isLink(path)) return null;
  const metadata = lstatSync(path);
  return metadata.isFile() && !metadata.isSymbolicLink() && readFileSync(path, "utf8").split("\n")[1] === MARKER;
}

function isLink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const fileSha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

function install(options) {
  const prefix = qaPrefix(options.prefix);
  if (options.homes.length === 0 || options.homes.length > 4) throw new UsageError("give one to four --home <path>=<slot>");
  const homes = options.homes.map(qaHome);
  const bin = join(prefix, "bin");
  mkdirSync(bin, { recursive: true, mode: 0o755 });
  for (const harness of options.harnesses) {
    if (ownsBinEntry(join(bin, harness)) === false) {
      throw new UsageError(`refusing to replace ${join(bin, harness)}: it is not a QA fake (a real ${harness} is installed there)`);
    }
  }
  const lib = join(prefix, "lib", INSTALL_DIRECTORY);
  mkdirSync(lib, { recursive: true, mode: 0o755 });
  for (const file of RUNTIME_FILES) copyFileSync(join(SOURCE_DIRECTORY, file), join(lib, file));
  const node = realpathSync(process.execPath);
  for (const harness of options.harnesses) {
    writeFileSync(join(bin, harness), ["#!/bin/sh", MARKER,
      `# QA-only fake ${harness} for the 5.5 mid-task switch receipt (ENG-771). Remove: install.mjs uninstall --prefix <this prefix>.`,
      `exec ${shellQuote(node)} ${shellQuote(join(lib, `${harness}.mjs`))} "$@"`, ""].join("\n"), { mode: 0o755 });
  }
  // preflight.mts compares every installed file with these hashes, and the lib files with the checkout.
  const sha256 = Object.fromEntries([
    ...options.harnesses.map((harness) => `bin/${harness}`),
    ...RUNTIME_FILES.map((file) => `lib/${INSTALL_DIRECTORY}/${file}`),
  ].map((relative) => [relative, fileSha256(join(prefix, relative))]));
  writeFileSync(join(lib, IDENTITY_FILE), `${JSON.stringify({ version: 1, kind: INSTALL_DIRECTORY, handle: QA_HANDLE,
    prefix, homes, harnesses: options.harnesses, sha256, installedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o644 });
  return { installed: options.harnesses.map((harness) => join(bin, harness)), lib, homes, sha256 };
}

function uninstall(options) {
  const prefix = qaPrefix(options.prefix);
  const removed = [];
  for (const harness of HARNESSES) {
    const path = join(prefix, "bin", harness);
    const owned = ownsBinEntry(path);
    if (owned === true) { rmSync(path); removed.push(path); }
  }
  const lib = join(prefix, "lib", INSTALL_DIRECTORY);
  if (existsSync(join(lib, IDENTITY_FILE))) {
    const identity = JSON.parse(readFileSync(join(lib, IDENTITY_FILE), "utf8"));
    if (identity.kind !== INSTALL_DIRECTORY) throw new UsageError(`${lib} is not a QA fake install`);
    rmSync(lib, { recursive: true });
    removed.push(lib);
  }
  if (options.purgeReceipts) {
    for (const home of options.homes.map(qaHome)) {
      const receipts = join(home.path, RECEIPT_DIRECTORY);
      if (existsSync(receipts) && !isLink(receipts)) { rmSync(receipts, { recursive: true }); removed.push(receipts); }
    }
  }
  return { removed };
}

function status(options) {
  const prefix = realDirectory(options.prefix, "--prefix");
  const lib = join(prefix, "lib", INSTALL_DIRECTORY);
  const identityPath = join(lib, IDENTITY_FILE);
  return {
    prefix,
    bins: Object.fromEntries(HARNESSES.map((harness) => [harness, ownsBinEntry(join(prefix, "bin", harness)) === true ? "qa-fake"
      : ownsBinEntry(join(prefix, "bin", harness)) === false ? "other" : "absent"])),
    identity: existsSync(identityPath) ? JSON.parse(readFileSync(identityPath, "utf8")) : null,
  };
}

try {
  const options = parseArguments(process.argv.slice(2));
  const result = options.command === "install" ? install(options)
    : options.command === "uninstall" ? uninstall(options) : status(options);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`matrix-qa-fake-harness install: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(error instanceof UsageError ? 2 : 1);
}
