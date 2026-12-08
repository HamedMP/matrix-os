import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { binaryUncheckedHit, isStoreFindingRemovable, scanDeterministicSecrets, type StoreScanHit } from "../../../packages/contracts/src/store/index.js";
import {
  applyFileHashes, applyScan, decide, emptyScrubState, includedFindings, isLocked, leaveOut, markSeen, submitGuard, ScrubDecisionError, type ScrubState,
} from "../../../packages/gateway/src/store/publish-state.js";

/** A fake key in the Stripe live-key shape, assembled at runtime so no key-shaped literal is committed. */
const FAKE_STRIPE = ["sk", "live", "51HxyzABCDEFGHIJKLMNOPQRS"].join("_");

/**
 * Model-based test of the draft scrub state against StorePublish.tla's invariants: random action
 * sequences (scan, decide, mark seen, leave out, rebuild any files with new contents) and, whenever
 * the guard says submit is allowed, a fresh scan of every included file's *current* bytes must find
 * nothing unresolved and no locked secret kept.
 */
const SNIPPETS = [
  "const ok = 1;",
  "const key = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123';",
  "contact: maya@acme.studio",
  "fetch('/home/maya/photos/garden.jpg')",
  `const stripe = '${FAKE_STRIPE}';`,
  "title: 'Garden planner'",
];
/** A binary file: its contents are never scanned, so every scan reports the one "not checked" finding. */
const BINARY = "assets/photo.png";
const FILES = ["src/app.ts", "src/data.json", "dist/assets/index.js", "README.md", BINARY];
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const scan = (file: string, text: string): StoreScanHit[] => (file === BINARY ? [binaryUncheckedHit(file)] : scanDeterministicSecrets(text));

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

let submittable = 0;
function invariantHolds(state: ScrubState, contents: Record<string, string>): void {
  const guard = submitGuard(state);
  if (!guard.ok) return;
  submittable += 1;
  const excluded = new Set(state.excluded);
  const known = new Map(includedFindings(state).map(f => [f.id, f]));
  for (const [file, text] of Object.entries(contents)) {
    if (excluded.has(file)) continue;
    const fresh = applyScan(applyFileHashes(emptyScrubState(), { [file]: sha(text) }), file, sha(text), scan(file, text));
    // An included binary file was always shown to the owner.
    if (file === BINARY) expect(fresh.findings).toHaveLength(1);
    for (const finding of fresh.findings) {
      const recorded = known.get(finding.id);
      expect(recorded, `unrevealed finding in ${file}`).toBeDefined();
      expect(["removed", "kept"]).toContain(recorded!.state);
      if (isLocked(recorded!)) expect(recorded!.state).toBe("removed");
      // Bytes that cannot be rewritten are published only as an explicit Keep, never as "removed".
      if (!isStoreFindingRemovable(recorded!)) expect(recorded!.state).toBe("kept");
    }
  }
}

describe("publish scrub state vs the TLA+ model (StorePublish.tla)", () => {
  it("property: whenever submit is allowed, nothing in the current bytes is unrevealed, undecided or a kept secret", () => {
    for (let run = 0; run < 400; run += 1) {
      const next = rng(run + 1);
      const pick = <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
      const write = () => Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(SNIPPETS)).join("\n");
      const contents: Record<string, string> = Object.fromEntries(FILES.map(f => [f, write()]));
      let state = applyFileHashes(emptyScrubState(), Object.fromEntries(Object.entries(contents).map(([f, t]) => [f, sha(t)])));
      for (let step = 0; step < 40; step += 1) {
        const action = Math.floor(next() * 6);
        if (action === 0) { const file = pick(FILES); state = applyScan(state, file, sha(contents[file]!), scan(file, contents[file]!)); }
        else if (action === 1 && state.findings.length) {
          const finding = pick(state.findings);
          try { state = decide(state, finding.id, next() < 0.5 ? "kept" : "removed"); }
          catch (error) { expect(error).toBeInstanceOf(ScrubDecisionError); }
        }
        else if (action === 2 && state.findings.length) state = markSeen(state, pick(state.findings).kind);
        else if (action === 3 && next() < 0.2) state = leaveOut(state, pick(FILES));
        else if (action === 4 && next() < 0.3) {
          // A rebuild (agent fix) rewrites any files, not only the one with the secret.
          for (const file of FILES) if (next() < 0.4) contents[file] = write();
          state = applyFileHashes(state, Object.fromEntries(Object.entries(contents).map(([f, t]) => [f, sha(t)])));
        }
        else if (action === 5) for (const f of state.findings) { if (f.state === "unseen") state = decide(state, f.id, isStoreFindingRemovable(f) ? "removed" : "kept"); state = markSeen(state, f.kind); }
        invariantHolds(state, contents);
      }
    }
    // Non-vacuous: the guard opened often enough for the invariant to be exercised.
    expect(submittable).toBeGreaterThan(200);
  });

  it("a high-confidence secret in normal source is removed and can never be restored", () => {
    const text = "const key = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123';";
    let state = applyFileHashes(emptyScrubState(), { "src/app.ts": sha(text) });
    state = applyScan(state, "src/app.ts", sha(text), scanDeterministicSecrets(text));
    expect(state.findings[0]).toMatchObject({ kind: "secret", state: "removed", maskedBefore: "sk-ant…23" });
    expect(() => decide(state, state.findings[0]!.id, "kept")).toThrow(ScrubDecisionError);
  });

  it("a binary file holds submit back until it is kept or left out; Remove is refused (Codex P0)", () => {
    const hashes = { "data.sqlite": sha("rows"), "index.html": sha("<html>") };
    let state = applyFileHashes(emptyScrubState(), hashes);
    state = applyScan(state, "index.html", hashes["index.html"], []);
    state = applyScan(state, "data.sqlite", hashes["data.sqlite"], [binaryUncheckedHit("data.sqlite")]);
    state = markSeen(state, "private_file");
    const [finding] = state.findings;
    expect(finding).toMatchObject({ kind: "private_file", ruleId: "binary.unchecked", confidence: "medium", state: "unseen" });
    expect(submitGuard(state)).toEqual({ ok: false, reason: "unresolved" });
    expect(() => decide(state, finding!.id, "removed")).toThrow(ScrubDecisionError);
    expect(submitGuard(decide(state, finding!.id, "kept"))).toEqual({ ok: true, reason: "ok" });
    expect(submitGuard(leaveOut(state, "data.sqlite"))).toEqual({ ok: true, reason: "ok" });
  });

  it("a secret in minified code blocks submit until the file is left out", () => {
    const text = `var a='${FAKE_STRIPE}';`;
    let state = applyFileHashes(emptyScrubState(), { "dist/assets/index.js": sha(text), "index.html": sha("<html>") });
    state = applyScan(state, "dist/assets/index.js", sha(text), scanDeterministicSecrets(text));
    state = applyScan(state, "index.html", sha("<html>"), []);
    state = markSeen(state, "secret");
    expect(submitGuard(state)).toEqual({ ok: false, reason: "blocked" });
    state = leaveOut(state, "dist/assets/index.js");
    expect(submitGuard(state)).toEqual({ ok: true, reason: "ok" });
  });

  it("a rebuild that changes a file that had passed invalidates it, so a planted email is found", () => {
    let state = applyFileHashes(emptyScrubState(), { "dist/a.js": sha("ok") });
    state = applyScan(state, "dist/a.js", sha("ok"), []);
    expect(submitGuard(state).ok).toBe(true);
    const planted = "send('maya@acme.studio')";
    state = applyFileHashes(state, { "dist/a.js": sha(planted) });
    expect(submitGuard(state)).toEqual({ ok: false, reason: "scrub_incomplete" });
    state = applyScan(state, "dist/a.js", sha(planted), scanDeterministicSecrets(planted));
    expect(submitGuard(state)).toEqual({ ok: false, reason: "unresolved" });
  });

  it("zero files is never a pass", () => {
    expect(submitGuard(emptyScrubState())).toEqual({ ok: false, reason: "scrub_incomplete" });
  });
});
