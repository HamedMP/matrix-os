// QA receipts for the fake harnesses: one small JSON file per run under the QA home, so a
// hosted capture can show what the fake received. Bounded: at most MAX_RECEIPTS per harness
// (oldest removed on write, symlinks never followed), each field capped.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const RECEIPT_DIRECTORY = join(".matrix-qa-fake-harness", "receipts");
const MAX_RECEIPTS = 50;
const MAX_FIELD_CHARS = 8 * 1024;

export function boundedText(value) {
  if (typeof value !== "string") return null;
  return value.length <= MAX_FIELD_CHARS ? value : `${value.slice(0, MAX_FIELD_CHARS)}…`;
}

function receiptDirectory(home) {
  const directory = join(home, RECEIPT_DIRECTORY);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const metadata = lstatSync(directory);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error("QA receipt directory is not a private directory");
  return directory;
}

function prune(directory, harness) {
  const own = readdirSync(directory).filter((name) => name.startsWith(`${harness}-`) && name.endsWith(".json")).sort();
  for (const name of own.slice(0, Math.max(0, own.length - MAX_RECEIPTS))) {
    const path = join(directory, name);
    const metadata = lstatSync(path);
    if (metadata.isFile() && !metadata.isSymbolicLink()) unlinkSync(path);
  }
}

/** Writes one receipt exclusively (never overwrites) and returns its path. */
export function writeReceipt(home, harness, payload) {
  const directory = receiptDirectory(home);
  const stamp = new Date().toISOString().replaceAll(":", "-");
  const path = join(directory, `${harness}-${stamp}-${randomUUID().slice(0, 8)}.json`);
  writeFileSync(path, `${JSON.stringify({ version: 1, fake: "matrix-qa-fake-harness", harness, ...payload }, null, 2)}\n`,
    { flag: "wx", mode: 0o600 });
  prune(directory, harness);
  return path;
}
