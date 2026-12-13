import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AttentionCountsOutputSchema, AttentionListInputSchema, AttentionListOutputSchema,
  AttentionSetInputSchema, AttentionSetOutputSchema, attentionItemKey,
  type AttentionItemFacts, type AttentionItemRef,
} from "@matrix-os/contracts/studio";
import type { infer as Infer } from "zod/v4";

type Operation<I> = (input: I, options: { signal: AbortSignal }) => Promise<unknown>;

/** The host supplies its authenticated owner transport and the lifetime of that authority. */
export interface StudioAttentionSource {
  ownerKey: string;
  signal: AbortSignal;
  port: {
    counts: Operation<Record<string, never>>;
    list: Operation<Infer<typeof AttentionListInputSchema>>;
    set?: Operation<Infer<typeof AttentionSetInputSchema>>;
  };
}

export interface StudioAttentionVisit {
  item: AttentionItemRef;
  facts: Pick<AttentionItemFacts, "status" | "lastActivityAt">;
  /** The accepted live view's signal and a dispatch-time check of its current identity. */
  signal: AbortSignal;
  isCurrent(): boolean;
}

function eligibleVisit({ item, facts, signal, isCurrent }: StudioAttentionVisit) {
  return !signal.aborted && isCurrent() && facts.status === "done" && typeof facts.lastActivityAt === "string"
    && item.kind !== "native-terminal" && (item.kind !== "terminal" || Boolean(item.incarnation));
}

/** Optional owner shelves. History can render without any eligible live row or settle facts. */
export function useStudioAttention(source: StudioAttentionSource | null | undefined) {
  const { ownerKey, signal, port } = source ?? {};
  const authority = useMemo(() => ownerKey && signal && port ? { ownerKey, signal, port } : null, [ownerKey, signal, port]);
  const [revision, setRevision] = useState(0);
  const [countRefresh, setCountRefresh] = useState(0);
  const [countsRead, setCountsRead] = useState<{ authority: typeof authority; counts: Infer<typeof AttentionCountsOutputSchema> } | null>(null);
  const [retired, setRetired] = useState<typeof authority>(null);
  useEffect(() => {
    if (!authority || authority.signal.aborted) return;
    const request = new AbortController();
    const lifetime = AbortSignal.any([authority.signal, request.signal]);
    const retire = () => setRetired(authority);
    function readCounts() {
      if (!authority || lifetime.aborted) return;
      void authority.port.counts({}, { signal: lifetime }).then((reply) => {
        if (lifetime.aborted) return;
        const counts = AttentionCountsOutputSchema.parse(reply);
        setCountsRead({ authority, counts });
      }).catch((error: unknown) => {
        if (!lifetime.aborted) console.warn("[studio-attention] Count unavailable", error instanceof Error ? error.name : "UnknownError");
      });
    }
    const refresh = () => setCountRefresh((value) => value + 1);
    authority.signal.addEventListener("abort", retire, { once: true });
    const target = typeof window === "undefined" ? null : window;
    target?.addEventListener("focus", refresh);
    readCounts();
    return () => {
      request.abort();
      authority.signal.removeEventListener("abort", retire);
      target?.removeEventListener("focus", refresh);
    };
  }, [authority, countRefresh]);
  const list = useCallback(async (input: Infer<typeof AttentionListInputSchema>, caller: AbortSignal) => {
    if (!authority) throw new DOMException("Attention unavailable", "AbortError");
    const lifetime = AbortSignal.any([authority.signal, caller]);
    lifetime.throwIfAborted();
    const page = AttentionListOutputSchema.parse(await authority.port.list(AttentionListInputSchema.parse(input), { signal: lifetime }));
    lifetime.throwIfAborted();
    return { ...page, states: page.states.filter(({ item }) => item.kind !== "native-terminal") };
  }, [authority]);
  const visit = useCallback(async (view: StudioAttentionVisit) => {
    if (!authority?.port.set || authority.signal.aborted || !eligibleVisit(view)) return false;
    const input = AttentionSetInputSchema.safeParse({ item: view.item,
      action: { type: "settle", reason: "visit", activityAt: view.facts.lastActivityAt } });
    if (!input.success) return false;
    const lifetime = AbortSignal.any([authority.signal, view.signal]);
    try {
      const result = AttentionSetOutputSchema.parse(await authority.port.set(input.data, { signal: lifetime }));
      if (lifetime.aborted || !view.isCurrent() || attentionItemKey(result.state.item) !== attentionItemKey(view.item)) return false;
      if (result.eventId) setRevision((value) => value + 1);
      return true;
    } catch (error: unknown) {
      if (!lifetime.aborted) console.warn("[studio-attention] Visit could not settle", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }, [authority]);
  if (!authority || authority === retired || authority.signal.aborted) return null;
  return { ownerKey: authority.ownerKey, signal: authority.signal, counts: countsRead?.authority === authority ? countsRead.counts : null, list, revision, visit };
}

export type StudioAttention = NonNullable<ReturnType<typeof useStudioAttention>>;
