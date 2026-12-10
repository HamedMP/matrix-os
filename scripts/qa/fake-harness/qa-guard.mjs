// QA-only ingress guard for the fake Chat harness binaries (ENG-771, Figma 5.5 receipt #24e).
//
// The fakes may only ever run for the QA owner on the isolated QA runtime. The Chat adapters
// strip the gateway environment before spawning a harness (Pi keeps an allowlist; Claude gets
// the runtime HOME/PATH/MATRIX_NODE_PREFIX only), so MATRIX_HANDLE and MATRIX_RUNTIME_SLOT are
// usually absent. The guard therefore proves the QA runtime from what every launch does carry:
//   1. this file runs from <prefix>/lib/matrix-qa-fake-harness, next to the qa-identity.json
//      the QA installer wrote (a repo checkout or a copied file has no identity: refused);
//   2. MATRIX_NODE_PREFIX is that same QA prefix;
//   3. MATRIX_HOME (the gateway's own environment) or else HOME (a harness launch) is one of the
//      QA homes recorded at install, and that home's system/handle.json (written by the QA
//      gateway from MATRIX_HANDLE) names the QA handle;
//   4. MATRIX_HANDLE and MATRIX_RUNTIME_SLOT, when present, agree with 1-3.
// Any mismatch exits 78 before a single byte reaches stdout, so no adapter can read a
// protocol frame from a refused fake. The guard reads no credentials and opens no sockets.
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const QA_HANDLE = "studio-qa";
export const INSTALL_DIRECTORY = "matrix-qa-fake-harness";
export const IDENTITY_FILE = "qa-identity.json";
export const REFUSED_EXIT_CODE = 78;
const MAX_SMALL_FILE_BYTES = 16 * 1024;

class Refused extends Error {
  constructor(reason) {
    super(reason);
    this.name = "Refused";
  }
}

function real(path) {
  if (typeof path !== "string" || path.length === 0 || path.length > 4096 || path.includes("\0")) {
    throw new Refused("path_invalid");
  }
  try {
    return realpathSync(path);
  } catch (error) {
    throw new Refused(error instanceof Error && "code" in error ? `path_unresolvable_${String(error.code).toLowerCase()}` : "path_unresolvable");
  }
}

function readSmallJson(path, reason) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Refused(`${reason}_${error instanceof Error && "code" in error ? String(error.code).toLowerCase() : "unreadable"}`);
  }
  if (Buffer.byteLength(text) > MAX_SMALL_FILE_BYTES) throw new Refused(`${reason}_too_large`);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Refused(`${reason}_${error instanceof SyntaxError ? "malformed" : "unreadable"}`);
  }
}

/** Throws Refused unless this process is a fake launched by the QA runtime. */
export function checkQaRuntime(moduleUrl, env = process.env) {
  const selfDirectory = real(dirname(fileURLToPath(moduleUrl)));
  const identity = readSmallJson(join(selfDirectory, IDENTITY_FILE), "identity");
  if (!identity || identity.version !== 1 || identity.kind !== INSTALL_DIRECTORY || identity.handle !== QA_HANDLE
    || typeof identity.prefix !== "string" || !Array.isArray(identity.homes) || identity.homes.length === 0
    || identity.homes.length > 4) {
    throw new Refused("identity_invalid");
  }
  const prefix = real(identity.prefix);
  if (prefix !== identity.prefix) throw new Refused("identity_prefix_moved");
  if (selfDirectory !== join(prefix, "lib", INSTALL_DIRECTORY)) throw new Refused("not_installed_in_qa_prefix");
  if (env.MATRIX_NODE_PREFIX === undefined || real(env.MATRIX_NODE_PREFIX) !== prefix) throw new Refused("node_prefix_mismatch");
  // The gateway's own probes (the Codex event bridge's `codex --version`, the model catalog) run
  // with the gateway process environment, whose HOME is the OS home on QA; its MATRIX_HOME names
  // the runtime. Harness launches set HOME to the runtime home and may omit MATRIX_HOME.
  const homeVariable = env.MATRIX_HOME ?? env.HOME;
  if (homeVariable === undefined) throw new Refused("home_missing");
  const home = real(homeVariable);
  const entry = identity.homes.find((candidate) => candidate && candidate.path === home);
  if (!entry || typeof entry.slot !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.slot)) {
    throw new Refused("home_not_qa");
  }
  const handle = readSmallJson(join(home, "system", "handle.json"), "home_handle");
  if (!handle || handle.handle !== QA_HANDLE) throw new Refused("home_handle_mismatch");
  if (env.MATRIX_HANDLE !== undefined && env.MATRIX_HANDLE !== QA_HANDLE) throw new Refused("handle_mismatch");
  if (env.MATRIX_RUNTIME_SLOT !== undefined && env.MATRIX_RUNTIME_SLOT !== entry.slot) throw new Refused("slot_mismatch");
  return { handle: QA_HANDLE, home, slot: entry.slot, prefix };
}

/** The fakes' entry check: refuse with a stderr reason and exit 78, never writing stdout. */
export function requireQaRuntime(moduleUrl, harness) {
  try {
    return checkQaRuntime(moduleUrl);
  } catch (error) {
    const reason = error instanceof Refused ? error.message : "guard_failed";
    process.stderr.write(`matrix-qa-fake-harness(${harness}): refused: ${reason}. This fake runs only on the isolated QA runtime.\n`);
    process.exit(REFUSED_EXIT_CODE);
  }
}
