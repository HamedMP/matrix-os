// swarm-stub: featureGate(flag) from WS-2 (packages/contracts/src/public-api/flags.ts). Until it lands,
// the Brain gate reads the local-dev MATRIX_FLAGS list (2773 F1): comma-separated flag ids, or "*".
// The integrator replaces `readBrainFlags` with WS-2's featureGate; callers keep the same shape.

export const BRAIN_FLAGS = [
  "studio_v2",
  "studio_v2_brain",
  "brain_company",
  "brain_her",
  "brain_personal_apps",
  "brain_travel_time",
  "brain_chores_sharing",
  "brain_ingest_kill",
  "brain_company_answers_kill",
] as const;
export type BrainFlag = (typeof BRAIN_FLAGS)[number];

export interface BrainFlagReader {
  isOn(flag: BrainFlag): boolean;
}

const MAX_FLAGS = 256;

/** Reads flags at call time, so a flag flip needs no restart. Fails closed on anything unexpected. */
export function readBrainFlags(env: NodeJS.ProcessEnv = process.env): BrainFlagReader {
  return {
    isOn(flag) {
      const raw = env.MATRIX_FLAGS;
      if (typeof raw !== "string" || raw.length > 8192) return false;
      const flags = raw.split(",", MAX_FLAGS).map((value) => value.trim()).filter(Boolean);
      if (flags.includes(`-${flag}`)) return false;
      // Kill switches are never implied by "*".
      if (flag.endsWith("_kill")) return flags.includes(flag);
      return flags.includes("*") || flags.includes(flag);
    },
  };
}

/** Personal Brain is on only with the program umbrella and the workstream flag. */
export function isBrainEnabled(flags: BrainFlagReader): boolean {
  return flags.isOn("studio_v2") && flags.isOn("studio_v2_brain");
}
