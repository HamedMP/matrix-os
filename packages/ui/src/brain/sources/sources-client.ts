// swarm-stub: @matrix-os/client/brain sources ops (WS-2 package base); same shapes as the gateway routes.
import type { z } from "zod/v4";
import {
  BrainErrorCodeSchema, BrainForgetPendingSchema, BrainForgetPreviewSchema, BrainSourceSchema, BrainSourcesProgressSchema,
  type BrainErrorCode, type BrainSource, type BrainSourceKind, type BrainSourceScopes, type BrainSourcesProgress,
} from "@matrix-os/contracts/brain";
import type { BrainFetch } from "../brain-client.js";

export type BrainForgetPreview = z.infer<typeof BrainForgetPreviewSchema>;
export type BrainForgetPending = z.infer<typeof BrainForgetPendingSchema>;

export class SourcesRequestError extends Error {
  constructor(readonly status: number, readonly code: BrainErrorCode | undefined) {
    super(code ?? `http_${status}`);
    this.name = "SourcesRequestError";
  }
}

/** Brain sources (Gmail, Calendar): consent, status, Forget with undo (spec S-2, S-4, C3/C10/C11). */
export interface BrainSourcesClient {
  list(): Promise<BrainSourcesProgress>;
  connect(kind: BrainSourceKind): Promise<BrainSource>;
  updateConsent(ref: string, baseRevision: number, scopes: BrainSourceScopes): Promise<BrainSource>;
  forgetPreview(ref: string): Promise<BrainForgetPreview>;
  forget(ref: string, baseRevision: number): Promise<BrainForgetPending>;
  undoForget(ref: string, baseRevision: number): Promise<BrainSource>;
}

export function createSourcesClient(fetch: BrainFetch): BrainSourcesClient {
  async function call<T>(method: string, path: string, parse: (value: unknown) => T, body?: unknown): Promise<T> {
    const response = await fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20_000) });
    if (!response.ok) {
      let code: BrainErrorCode | undefined;
      try {
        const parsed = BrainErrorCodeSchema.safeParse(((await response.json()) as { code?: unknown }).code);
        code = parsed.success ? parsed.data : undefined;
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) throw error;
      }
      throw new SourcesRequestError(response.status, code);
    }
    return parse(await response.json());
  }
  const base = "/api/brain/sources";
  const at = (ref: string) => `${base}/${encodeURIComponent(ref)}`;
  return {
    list: () => call("GET", base, (value) => BrainSourcesProgressSchema.parse(value)),
    connect: (kind) => call("POST", `${at(kind)}/connect`, (value) => BrainSourceSchema.parse(value), {}),
    updateConsent: (ref, baseRevision, scopes) => call("PUT", `${at(ref)}/consent`, (value) => BrainSourceSchema.parse(value), { baseRevision, scopes }),
    forgetPreview: (ref) => call("GET", `${at(ref)}/forget-preview`, (value) => BrainForgetPreviewSchema.parse(value)),
    forget: (ref, baseRevision) => call("POST", `${at(ref)}/forget`, (value) => BrainForgetPendingSchema.parse(value), { baseRevision }),
    undoForget: (ref, baseRevision) => call("POST", `${at(ref)}/forget/undo`, (value) => BrainSourceSchema.parse(value), { baseRevision }),
  };
}
