/**
 * The critic's place in a compose turn (spec 2797 → Quality loop). After the
 * first commit, the committed view is reviewed once. At or above the bar, or
 * when the review is skipped (busy, no vision route, 20 s, failure), the turn
 * ends as composed. Below the bar, the draft restarts from the committed
 * revision and the commit tool answers with the critic's notes: the kernel
 * may patch and commit once more. Whatever the revision pass does, the first
 * commit is already saved and is the result if the pass saves nothing.
 */
import type { BlackboardView, JsonPatchOp, Space } from "@matrix-os/contracts/blackboard";
import type { BlackboardToolResult } from "@matrix-os/kernel";
import { TurnDraft } from "./compose-drafts.js";
import type { ComposeRoute } from "./compose-routing.js";
import type { ComposeTurn } from "./compose-turns.js";
import type { TurnCritic } from "./critic.js";

/** A saved commit, held until the turn ends. */
export interface FirstCommit {
  revision: number | null;
  summary: string;
  change: { viewId: string; revision: number | null; created: boolean; ops: JsonPatchOp[]; spaceRevision: number | null };
}

export const REVISION_PASS_NOTE =
  "Saved. A design check scored this view below the bar. You have one revision pass: patch the view to address the notes, then call views_commit once more. If you do not, the saved view stands.";

/** The tool answer that opens the revision pass, or null when the turn should end now. */
export async function revisionPass(input: {
  critic: TurnCritic;
  turn: ComposeTurn;
  route: ComposeRoute;
  space(): Promise<{ space: Space }>;
  /** The view as committed (the commit may have rebased onto an owner edit). */
  view(): Promise<{ view: BlackboardView; revision: number }>;
  log: { warn(message: string, detail?: Record<string, string>): void };
}): Promise<BlackboardToolResult | null> {
  const { turn } = input;
  let view: BlackboardView;
  let revision: number;
  let space: Space;
  try {
    ({ view, revision } = await input.view());
    ({ space } = await input.space());
  } catch (error) {
    input.log.warn("[blackboard/critic] committed view unreadable; review skipped", { error: error instanceof Error ? error.name : "unknown" });
    return null;
  }
  const verdict = await input.critic.review({
    ownerId: turn.ownerId, turnId: turn.id, route: input.route, view, theme: space.theme, request: turn.text, signal: turn.controller.signal,
  });
  if (verdict.status !== "below" || turn.state !== "running") return null;
  turn.draft = new TurnDraft({ viewId: turn.viewId, isNew: false, base: view, baseRevision: revision });
  return { ok: true, revision, critique: { scores: verdict.score.scores, notes: verdict.score.notes }, next: REVISION_PASS_NOTE };
}
