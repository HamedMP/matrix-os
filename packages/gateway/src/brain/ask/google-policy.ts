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

export interface GoogleSnippetVersion { id: string; contentHash: string }

export async function authorizeBrainGoogleSnippets(
  db: Kysely<BrainDatabase>, policy: BrainGoogleAskPolicy, ownerId: string, route: BrainAnswerRoute,
  rows: readonly GoogleSnippetVersion[], signal: AbortSignal, previous?: ReadonlyMap<string, GoogleCopy>,
): Promise<ReadonlyMap<string, GoogleCopy> | null> {
  try {
    const store = createGoogleProvenanceStore(db);
    const copies = new Map<string, GoogleCopy>();
    for (const { id, contentHash } of rows) {
      const copy = await awaitBrainOperation(signal, () => store.inspect(ownerId, "derived", brainCopyRef("item", id)));
      if (!copy || copy.contentHash !== contentHash || copy.state !== "active" || Date.parse(copy.retentionDeadline) <= Date.now()) return null;
      const expected = previous?.get(id);
      if (previous && (expected?.id !== copy.id || expected.revision !== copy.revision)) return null;
      copies.set(id, copy);
    }
    const input = await awaitBrainOperation(signal, () => policy.resolve(ownerId, route, [...copies.values()], signal));
    if (!input || input.binding.ownerId !== ownerId) return null;
    const decision = await awaitBrainOperation(signal, () => authorizeGoogleInference(policy.authority, { ...input, signal, phase: "dispatch" }));
    return decision.allowed && decision.googleOrigin ? copies : null;
  } catch (error: unknown) {
    console.warn("[brain] Google snippets withheld:", error instanceof Error ? error.name : typeof error);
    return null;
  }
}
