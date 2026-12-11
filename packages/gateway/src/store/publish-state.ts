import { createHash } from "node:crypto";
import { isStoreFindingRemovable, maskSecret, type StoreFindingKind, type StoreScanHit, type StoreScrubFinding } from "@matrix-os/contracts/store";

/**
 * The draft's scrub state, the implementation of `specs/2786-matrix-store/models/StorePublish.tla`:
 * a scan is a snapshot of one file's bytes (by sha256); a changed file invalidates its scan and its
 * decisions (`applyFileHashes`); the submit guard needs every included file scanned at its current
 * hash and every revealed finding resolved, with blocked secrets removed or left out.
 */
export interface ScrubFileState {
  sha256: string;
  scannedSha: string | null;
  findingStarts?: Record<string, number>;
}
export interface ScrubState {
  files: Record<string, ScrubFileState>;
  findings: StoreScrubFinding[];
  excluded: string[];
  seenGroups: StoreFindingKind[];
}

export type SubmitGuard = { ok: true; reason: "ok" } | { ok: false; reason: "scrub_incomplete" | "unresolved" | "blocked" | "unseen_groups" };

export function emptyScrubState(): ScrubState {
  return { files: {}, findings: [], excluded: [], seenGroups: [] };
}

export function findingId(file: string, hit: Pick<StoreScanHit, "ruleId" | "line" | "match" | "start">): string {
  const position = hit.start === undefined ? "" : `\0${hit.start}`;
  return createHash("sha256").update(`${file}\0${hit.ruleId}\0${hit.line}\0${hit.match}${position}`).digest("hex").slice(0, 24);
}

/** Records the current hash of every file; changed or new files lose their scan and their findings. */
export function applyFileHashes(state: ScrubState, hashes: Record<string, string>): ScrubState {
  const files: Record<string, ScrubFileState> = {};
  const changed = new Set<string>();
  for (const [path, sha256] of Object.entries(hashes)) {
    const previous = state.files[path];
    const same = previous?.sha256 === sha256;
    if (!same) changed.add(path);
    files[path] = same ? previous : { sha256, scannedSha: null };
  }
  for (const path of Object.keys(state.files)) if (!(path in hashes)) changed.add(path);
  const findings = state.findings.filter(f => !changed.has(f.file));
  // Groups that lost findings to a rebuild must be reviewed again (R-SC-8 applies again).
  const touchedKinds = new Set(state.findings.filter(f => changed.has(f.file)).map(f => f.kind));
  // An exclusion applies to the bytes the owner reviewed, just like a scan decision.
  const excluded = state.excluded.filter(path => Object.hasOwn(files, path) && !changed.has(path));
  return { files, findings, excluded, seenGroups: state.seenGroups.filter(k => !touchedKinds.has(k)) };
}

/** Minified or vendored code cannot be rewritten safely, so a secret there blocks publishing (R-SC-9). */
export function isUnsafeToRewrite(file: string): boolean {
  return /\.min\.(?:js|css)$/.test(file) || /(?:^|\/)(?:vendor|node_modules)\//.test(file) || /^dist\/assets\/[^/]+\.js$/.test(file);
}

/** High-confidence secrets and credentials are locked: they can never be restored (R-SC-7). */
export function isLocked(finding: Pick<StoreScrubFinding, "kind" | "confidence">): boolean {
  return finding.kind === "credential" || (finding.kind === "secret" && finding.confidence === "high");
}

function initialState(file: string, hit: StoreScanHit): StoreScrubFinding["state"] {
  if (!isLocked(hit)) return "unseen";
  return hit.kind === "credential" || isUnsafeToRewrite(file) ? "blocked" : "removed";
}

/** A scan reveals the findings in one file's current bytes. */
export function applyScan(state: ScrubState, file: string, sha256: string, hits: readonly StoreScanHit[]): ScrubState {
  const current = state.files[file];
  if (!current || current.sha256 !== sha256) return state; // the file changed under the scan: rescan later
  const findings = state.findings.filter(f => f.file !== file);
  const findingStarts: Record<string, number> = {};
  for (const hit of hits) {
    const id = findingId(file, hit);
    if (hit.start !== undefined) findingStarts[id] = hit.start;
    findings.push({
      id, kind: hit.kind, ruleId: hit.ruleId, file, line: hit.line,
      maskedBefore: maskSecret(hit.match), after: hit.after, confidence: hit.confidence,
      state: initialState(file, hit),
      why: hit.why,
    });
  }
  const seenGroups = hits.length ? state.seenGroups.filter(k => !hits.some(h => h.kind === k)) : state.seenGroups;
  return { ...state, files: { ...state.files, [file]: { sha256, scannedSha: sha256, findingStarts } }, findings, seenGroups };
}

export class ScrubDecisionError extends Error {
  override readonly name = "ScrubDecisionError";
  constructor(readonly reason: "not_found" | "blocked") { super(reason); }
}

/**
 * Remove or keep a finding. Blocked (high-confidence) secrets can never be kept (R-SC-7). A finding
 * that cannot be rewritten out of its file (an unchecked binary file) can never be "removed": the
 * owner keeps it knowingly or leaves the file out.
 */
export function decide(state: ScrubState, id: string, decision: "removed" | "kept"): ScrubState {
  const finding = state.findings.find(f => f.id === id);
  if (!finding) throw new ScrubDecisionError("not_found");
  // Blocked: only leaving the file out or a fix that changes the file clears it. Locked: never kept.
  if (finding.state === "blocked" || (decision === "kept" && isLocked(finding))) throw new ScrubDecisionError("blocked");
  if (decision === "removed" && !isStoreFindingRemovable(finding)) throw new ScrubDecisionError("blocked");
  return { ...state, findings: state.findings.map(f => f.id === id ? { ...f, state: decision } : f) };
}

export function leaveOut(state: ScrubState, file: string): ScrubState {
  if (!(file in state.files) || state.excluded.includes(file)) return state;
  return { ...state, excluded: [...state.excluded, file] };
}

export function markSeen(state: ScrubState, group: StoreFindingKind): ScrubState {
  return state.seenGroups.includes(group) ? state : { ...state, seenGroups: [...state.seenGroups, group] };
}

export function includedFindings(state: ScrubState): StoreScrubFinding[] {
  const excluded = new Set(state.excluded);
  return state.findings.filter(f => !excluded.has(f.file));
}

/** The submit guard: model invariants NoUnresolvedFindingPublished and BlockedNeverPublished. */
export function submitGuard(state: ScrubState): SubmitGuard {
  const excluded = new Set(state.excluded);
  const files = Object.entries(state.files).filter(([path]) => !excluded.has(path));
  if (files.length === 0 || files.some(([, f]) => f.scannedSha !== f.sha256)) return { ok: false, reason: "scrub_incomplete" };
  const included = includedFindings(state);
  if (included.some(f => f.state === "blocked")) return { ok: false, reason: "blocked" };
  if (included.some(f => f.state === "unseen")) return { ok: false, reason: "unresolved" };
  const groups = new Set(included.map(f => f.kind));
  if ([...groups].some(g => !state.seenGroups.includes(g))) return { ok: false, reason: "unseen_groups" };
  return { ok: true, reason: "ok" };
}
