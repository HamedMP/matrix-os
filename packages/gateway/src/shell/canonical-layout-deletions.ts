import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { TerminalRefSchema, type TerminalRef } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { writeUtf8FileAtomic } from "./atomic-write.js";

const MAX_DELETIONS = 256;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const Deletions = z.array(z.object({ ref: TerminalRefSchema, at: z.iso.datetime() }).strict()).max(MAX_DELETIONS);
type Deletion = z.infer<typeof Deletions>[number];
type Workspace = { id: string; tabs: readonly { id: string }[] };
export type CanonicalInventory = () => Promise<readonly Workspace[]>;

export function canonicalLayoutKey(ref: TerminalRef): string {
  return `${ref.workspaceId}:${ref.tabId}`;
}

/** Keep canonical refs outside the legacy layout JSON, whose strict schema accepts only shell names. */
export class CanonicalLayoutDeletions {
  private readonly path: string;

  constructor(homePath: string, private readonly now: () => Date, private readonly inventory: CanonicalInventory) {
    this.path = join(homePath, "system", "terminal-window-canonical-deletions.json");
  }

  private async read(): Promise<Deletion[]> {
    let raw: string;
    try {
      raw = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const cutoff = this.now().getTime() - RETENTION_MS;
    try {
      return Deletions.parse(JSON.parse(raw)).filter(entry => Date.parse(entry.at) >= cutoff);
    } catch (error) {
      throw new Error("Invalid canonical layout deletion history", { cause: error });
    }
  }

  private write(entries: Deletion[]): Promise<void> {
    return writeUtf8FileAtomic(this.path, JSON.stringify(Deletions.parse(entries)), 0o600);
  }

  private async liveNames(): Promise<Set<string>> {
    const workspaces = await this.inventory();
    return new Set(workspaces.flatMap(workspace => workspace.tabs.map(tab => canonicalLayoutKey({ workspaceId: workspace.id, tabId: tab.id }))));
  }

  /** Record positive runtime confirmation before rewriting layouts so the next read can finish cleanup. */
  async remember(ref: TerminalRef): Promise<void> {
    const entries = await this.read();
    const name = canonicalLayoutKey(ref);
    if (entries.some(entry => canonicalLayoutKey(entry.ref) === name)) return;
    await this.write([...entries.slice(-(MAX_DELETIONS - 1)), { ref, at: this.now().toISOString() }]);
  }

  /** Only deliberate closes can filter a layout. A live reused reference belongs to its new session. */
  async absent(referenced: ReadonlySet<string>, operation: "read" | "save"): Promise<Set<string>> {
    const entries = await this.read();
    const relevant = entries.filter(entry => referenced.has(canonicalLayoutKey(entry.ref)));
    if (!relevant.length) return new Set();
    let live: Set<string>;
    try {
      live = await this.liveNames();
    } catch (error) {
      // Keep recovery views readable. A save that would reintroduce a deleted ref must retry.
      if (operation === "save") throw error;
      console.warn("[terminal-layout] deferred canonical reconciliation:", error instanceof Error ? error.name : "UnknownError");
      return new Set();
    }
    const names = relevant.map(entry => canonicalLayoutKey(entry.ref));
    const reused = new Set(names.filter(name => live.has(name)));
    if (reused.size) await this.write(entries.filter(entry => !reused.has(canonicalLayoutKey(entry.ref))));
    return new Set(names.filter(name => !live.has(name)));
  }
}
