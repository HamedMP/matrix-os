import type { Kysely } from "kysely";
import { createGoogleProvenanceStore, type GoogleCopy } from "../../google-data/provenance/index.js";
import { authorizeGoogleInference, type GoogleDataInferenceAuthority } from "../../google-data/runtime/inference-policy.js";
import { awaitBrainOperation } from "../abort.js";
import type { BrainDatabase } from "../database.js";
import { brainCopyRef } from "../sources/provenance.js";
import type { BrainAnswerRoute } from "./service.js";

type InferenceInput = Parameters<GoogleDataInferenceAuthority["authorize"]>[0];

/** The host resolves the actual route binding and attaches the supplied copy origins to its policy context. */
export interface BrainGoogleAskPolicy {
  authority: GoogleDataInferenceAuthority;
  resolve(ownerId: string, route: BrainAnswerRoute, copies: readonly GoogleCopy[], signal: AbortSignal):
    Promise<Pick<InferenceInput, "binding" | "identity"> | null>;
}

export async function authorizeBrainGoogleSnippets(
  db: Kysely<BrainDatabase>, policy: BrainGoogleAskPolicy, ownerId: string, route: BrainAnswerRoute,
  rows: readonly string[], signal: AbortSignal,
): Promise<boolean> {
  try {
    const store = createGoogleProvenanceStore(db);
    const copies: GoogleCopy[] = [];
    for (const id of rows) {
      const copy = await awaitBrainOperation(signal, () => store.inspect(ownerId, "derived", brainCopyRef("item", id)));
      if (!copy || copy.state !== "active" || Date.parse(copy.retentionDeadline) <= Date.now()) return false;
      copies.push(copy);
    }
    const input = await awaitBrainOperation(signal, () => policy.resolve(ownerId, route, copies, signal));
    if (!input || input.binding.ownerId !== ownerId) return false;
    const decision = await awaitBrainOperation(signal, () => authorizeGoogleInference(policy.authority, { ...input, signal, phase: "dispatch" }));
    return decision.allowed && decision.googleOrigin;
  } catch (error: unknown) {
    console.warn("[brain] Google snippets withheld:", error instanceof Error ? error.name : typeof error);
    return false;
  }
}
