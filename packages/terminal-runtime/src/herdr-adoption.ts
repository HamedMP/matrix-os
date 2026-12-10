import type { HerdrImportTerminal } from "@matrix-os/contracts/terminal-agent-status";
import { HERDR_LABEL, MATRIX_OWNER_VALUE } from "./herdr-labels.js";

/**
 * Herdr import, phase 3a (spec 2772 herdr-import.md): adopt terminals in place. A Herdr
 * space is adopted in one click minus a checklist; each terminal gets Matrix's labels in
 * its own session. A failed batch removes what it set; un-adopt removes exactly these
 * labels and never ends a program.
 */
export const HERDR_IMPORTED_FROM_LABEL = "matrix.imported-from";
export const HERDR_ADOPTION_LABELS = [HERDR_LABEL.owner, HERDR_LABEL.workspace, HERDR_LABEL.tab, HERDR_IMPORTED_FROM_LABEL] as const;
const MAX_ADOPT = 256;

export interface HerdrAdoptionEntry {
  address: string;
  internalName: string;
  name: string | null;
  title: string | null;
  cwd: string | null;
  /** Herdr's own tab, for grouping inside the space. */
  tab: { id: string; name: string | null } | null;
}

export interface HerdrAdoptionPlan {
  space: { id: string; name: string | null } | null;
  adopt: HerdrAdoptionEntry[];
  skipped: Array<{ address: string; reason: "excluded" | "adopted" }>;
}

type Call = (method: string, params: { terminal: string; labels: Record<string, string> }) => Promise<unknown>;

export class HerdrAdoptionError extends Error {
  constructor() {
    super("herdr_adoption_failed");
    this.name = "HerdrAdoptionError";
  }
}

export function planHerdrAdoption(input: {
  session: string;
  spaceId: string;
  exclude: readonly string[];
  terminals: readonly HerdrImportTerminal[];
  newInternalName: () => string;
}): HerdrAdoptionPlan {
  const inSpace = input.terminals.filter((terminal) => terminal.space?.id === input.spaceId);
  if (inSpace.length === 0) return { space: null, adopt: [], skipped: [] };
  const excluded = new Set(input.exclude);
  const plan: HerdrAdoptionPlan = { space: inSpace[0]!.space, adopt: [], skipped: [] };
  for (const terminal of inSpace) {
    if (excluded.has(terminal.address)) plan.skipped.push({ address: terminal.address, reason: "excluded" });
    else if (terminal.adopted) plan.skipped.push({ address: terminal.address, reason: "adopted" });
    else if (plan.adopt.length < MAX_ADOPT) {
      plan.adopt.push({ address: terminal.address, internalName: input.newInternalName(), name: terminal.name, title: terminal.title, cwd: terminal.cwd, tab: terminal.tab });
    }
  }
  return plan;
}

const removal = () => Object.fromEntries(HERDR_ADOPTION_LABELS.map((key) => [key, ""]));

/** Labels the plan's terminals; on any failure removes the labels already set and throws. */
export async function labelHerdrAdoption(input: {
  call: Call;
  session: string;
  workspaceSessionName: string;
  plan: HerdrAdoptionPlan;
}): Promise<HerdrAdoptionEntry[]> {
  const labelled: HerdrAdoptionEntry[] = [];
  for (const entry of input.plan.adopt) {
    try {
      await input.call("terminal.label", {
        terminal: entry.address,
        labels: {
          [HERDR_LABEL.owner]: MATRIX_OWNER_VALUE,
          [HERDR_LABEL.workspace]: input.workspaceSessionName,
          [HERDR_LABEL.tab]: entry.internalName,
          [HERDR_IMPORTED_FROM_LABEL]: input.session,
        },
      });
      labelled.push(entry);
    } catch (error: unknown) {
      console.warn("[terminal-runtime] herdr adoption: label failed", error instanceof Error ? error.name : "unknown_error");
      const { failed } = await unlabelHerdrTerminals({ call: input.call, addresses: labelled.map((done) => done.address) });
      if (failed.length > 0) console.warn("[terminal-runtime] herdr adoption: rollback left labels on", failed.length, "terminals");
      throw new HerdrAdoptionError();
    }
  }
  return labelled;
}

/** Removes Matrix's adoption labels; the programs keep running in Herdr. */
export async function unlabelHerdrTerminals(input: { call: Call; addresses: readonly string[] }): Promise<{ released: string[]; failed: string[] }> {
  const released: string[] = [];
  const failed: string[] = [];
  for (const address of input.addresses.slice(0, MAX_ADOPT)) {
    try {
      await input.call("terminal.label", { terminal: address, labels: removal() });
      released.push(address);
    } catch (error: unknown) {
      console.warn("[terminal-runtime] herdr un-adopt: label removal failed", error instanceof Error ? error.name : "unknown_error");
      failed.push(address);
    }
  }
  return { released, failed };
}
