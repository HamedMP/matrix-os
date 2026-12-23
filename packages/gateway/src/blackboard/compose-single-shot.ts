/**
 * A compose turn on a route that cannot run the eight-tool loop: the owner's
 * own subscription through App AI (the Codex or Claude login). The turn reads
 * what the tools would (catalog, source samples, the current view), asks for
 * the whole view or a patch in one answer, then saves it through the same
 * turn deps as the tools: the draft's checks, `compose.*` frames, and the
 * commit's repair rule (two repairs, then only the valid part is saved).
 *
 * At most three answers per turn. An answer that is not one JSON object in
 * the asked shape, or breaks a rule, is asked again with the reasons; after
 * the third the turn fails as `invalid` and the view is unchanged. The last
 * ask tells the model to reply instead when no block can make the change, and
 * a failed turn keeps an owner-safe reason (a fixed sentence per broken rule,
 * never the model's words). Owner data in the prompt stays fenced as
 * untrusted content.
 */
import { z } from "zod/v4";
import { BLACKBOARD_LIMITS, JsonPatchOpSchema, SpacePatchSchema, type JsonPatchOp, type SpacePatch } from "@matrix-os/contracts/blackboard";
import { fenceBlackboardView, type BlackboardToolDeps, type BlackboardToolResult } from "@matrix-os/kernel";
import { ComposeModelError } from "./compose-funded.js";
import { ownerReason } from "./compose-reasons.js";
import type { OwnComposeRoute } from "./compose-routing.js";

export const SINGLE_SHOT_ANSWERS = 3;
const MAX_ANSWER_CHARS = 128_000;
const MAX_CATALOG_CHARS = 24_000;
const MAX_SOURCES_CHARS = 16_000;
const MAX_PROMPT_CHARS = 150_000;
const MAX_FEEDBACK_ISSUES = 20;
const MAX_SPACE_CHARS = 4_000;
/** Top-level view fields an answer may set; `id` always stays the draft's. */
const VIEW_FIELDS = ["name", "kind", "apps", "state", "sources", "root"] as const;

export const SINGLE_SHOT_INSTRUCTIONS = [
  "This turn has no tools. Everything the tools would return is below. Answer with one JSON object and nothing else, in one of these shapes:",
  "- {\"view\": {\"name\": \"…\", \"sources\": {…}, \"root\": {…}}, \"summary\": \"…\"} to make the view, or to replace the current one. Add \"kind\", \"apps\" or \"state\" only when they change.",
  "- {\"ops\": [RFC 6902 ops against the current view], \"summary\": \"…\"} for a small change to the current view.",
  "- {\"space\": {\"theme\": {…}, \"composer\": {…}}, \"summary\": \"…\"} to change the theme (preset, accent, radius, density, type, ground, motion) or the composer. \"space\" may also sit beside \"view\" or \"ops\".",
  "- {\"reply\": \"…\"} to answer a question without changing anything.",
  "The summary is one line in sentence case and says only what changed on screen. Use only props a block lists; when nothing can make the change, reply and say so instead of claiming it. Every rule above is checked; a broken rule comes back to you once more with the reason.",
].join("\n");

const UNREADABLE = "the AI's answer was not something Matrix can draw";
const LAST_TRY = "This is your last answer. If no block in the catalog can make this, answer {\"reply\": \"…\"} instead: say plainly what you cannot do and what you can make.";

const Summary = z.string().trim().min(1).max(120);
const Space = SpacePatchSchema.optional();
const AnswerSchema = z.union([
  z.object({ reply: z.string().trim().min(1).max(4_000) }),
  z.object({ view: z.record(z.string(), z.unknown()), space: Space, summary: Summary }),
  z.object({ ops: z.array(JsonPatchOpSchema).min(1).max(BLACKBOARD_LIMITS.maxPatchOps), space: Space, summary: Summary }),
  z.object({ space: SpacePatchSchema, summary: Summary }),
]);
type Answer = z.infer<typeof AnswerSchema>;

export interface SingleShotInput {
  deps: BlackboardToolDeps;
  system: string;
  prompt: string;
  viewId: string;
  isNewView: boolean;
  signal: AbortSignal;
  selection: OwnComposeRoute;
  complete(input: { selection: OwnComposeRoute; prompt: string; signal: AbortSignal }): Promise<string>;
  /** The owner's space (theme and composer) as it is now, so the model can change it. */
  space?: () => Promise<unknown>;
}

/** The JSON object in an answer, also when the model wrapped it in prose or a code fence. */
export function parseSingleShotAnswer(raw: string): Answer | null {
  const text = raw.slice(0, MAX_ANSWER_CHARS);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const parsed = AnswerSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A whole-view answer as patch ops on the draft: each top-level field it sets. */
function viewOps(view: Record<string, unknown>): JsonPatchOp[] {
  return VIEW_FIELDS.filter((field) => Object.hasOwn(view, field)).map((field) => ({ op: "add", path: `/${field}`, value: view[field] }) as JsonPatchOp);
}

function bounded(value: unknown, maxChars: number): string {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

function issuesOf(result: BlackboardToolResult): string {
  const issues = Array.isArray(result.issues) ? result.issues.slice(0, MAX_FEEDBACK_ISSUES) : [];
  const lines = issues.map((issue) => {
    const { rule, message, nodeId } = (issue ?? {}) as { rule?: unknown; message?: unknown; nodeId?: unknown };
    return `- ${String(rule ?? "rule")}${typeof nodeId === "string" ? ` (${nodeId})` : ""}: ${String(message ?? "").slice(0, 200)}`;
  });
  return lines.length > 0 ? lines.join("\n") : `- ${String(result.message ?? "The view could not be saved").slice(0, 200)}`;
}

async function prompt(input: SingleShotInput): Promise<string> {
  const { deps } = input;
  const catalog = await deps.views.catalog();
  const sources = await deps.views.sources();
  const current = input.isNewView ? null : await deps.views.get(input.viewId) as { view?: unknown } | null;
  const space = input.space ? await input.space() : null;
  const parts = [
    input.system, SINGLE_SHOT_INSTRUCTIONS,
    "Block catalog:", bounded(catalog, MAX_CATALOG_CHARS),
    "App OS sources this view can read, with sample rows:", bounded(sources, MAX_SOURCES_CHARS),
    ...(space ? ["The space now:", bounded(space, MAX_SPACE_CHARS)] : []),
    ...(current?.view ? ["The current view:", fenceBlackboardView(current.view)] : []),
    input.prompt,
  ];
  return parts.join("\n\n").slice(0, MAX_PROMPT_CHARS);
}

function stillLive(input: SingleShotInput): void {
  input.signal.throwIfAborted();
  if (!input.deps.turns.isLive(input.deps.ownerId, input.deps.turnId)) throw new ComposeModelError("model");
}

export async function runSingleShotComposeTurn(input: SingleShotInput): Promise<{ text: string; tokensIn: number; tokensOut: number }> {
  const done = (text: string) => ({ text, tokensIn: 0, tokensOut: 0 });
  const base = await prompt(input);
  let feedback: string | null = null;
  let reason = UNREADABLE;
  for (let answers = 0; answers < SINGLE_SHOT_ANSWERS; answers += 1) {
    stillLive(input);
    const asked = feedback ? `${base}\n\n${feedback}${answers === SINGLE_SHOT_ANSWERS - 1 ? `\n${LAST_TRY}` : ""}` : base;
    const raw = await input.complete({ selection: input.selection, prompt: asked, signal: input.signal });
    stillLive(input);
    const answer = parseSingleShotAnswer(raw);
    if (!answer) {
      reason = UNREADABLE;
      feedback = "Your last answer was not one JSON object in a shape above. Answer again with only that JSON object.";
      continue;
    }
    if ("reply" in answer) return done(answer.reply);
    if (answer.space) {
      const staged = await input.deps.drafts.patchSpace(answer.space as SpacePatch, "Single answer");
      if (staged.ok !== true) {
        reason = ownerReason(staged);
        feedback = `Your last answer's space could not be applied:\n${issuesOf(staged)}\nAnswer again.`;
        continue;
      }
    }
    if ("ops" in answer || "view" in answer) {
      const patched = await input.deps.drafts.patch(input.viewId, "ops" in answer ? answer.ops : viewOps(answer.view), "Single answer");
      if (patched.ok !== true) {
        reason = ownerReason(patched);
        feedback = `Your last answer could not be applied:\n${issuesOf(patched)}\nAnswer again with the whole view in the "view" shape.`;
        continue;
      }
    }
    stillLive(input);
    const committed = await input.deps.drafts.commit("ops" in answer || "view" in answer ? input.viewId : undefined, answer.summary);
    if (committed.ok === true || committed.stop === true) return done("");
    reason = ownerReason(committed);
    feedback = `The view was not saved. Fix these rules:\n${issuesOf(committed)}\nAnswer again with the whole view in the "view" shape.`;
  }
  throw new ComposeModelError("invalid", reason);
}
