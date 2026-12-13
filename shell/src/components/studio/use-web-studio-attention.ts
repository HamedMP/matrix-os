"use client";

import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { AppOsCallReplySchema } from "@matrix-os/contracts/app-os";
import { useStudioAttention, type StudioAttentionSource } from "@matrix-os/ui/studio";
import type { SettingsSession } from "@/components/settings/sections/chat-defaults-session";

function webAttentionPort(session: SettingsSession): StudioAttentionSource["port"] {
  const read = (method: "counts" | "list") => async (input: unknown, options: { signal: AbortSignal }) => {
    const lifetime = AbortSignal.any([options.signal, AbortSignal.timeout(10_000)]);
    function checkCurrent() {
      lifetime.throwIfAborted();
      if (!session.isCurrent()) throw new DOMException("Attention owner session changed", "AbortError");
    }
    checkCurrent();
    const token = await session.token();
    checkCurrent();
    const response = await fetch(`/api/v1/studio.attention.${method}`, {
      method: "POST", credentials: "omit", cache: "no-store", redirect: "error", signal: lifetime,
      headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
    });
    checkCurrent();
    if (!response.ok) throw new Error("Attention request unavailable");
    const reply = AppOsCallReplySchema.safeParse(await response.json());
    checkCurrent();
    if (!reply.success || !reply.data.ok) throw new Error("Attention request unavailable");
    return reply.data.result;
  };
  return { counts: read("counts"), list: read("list") };
}

function bindWebAttentionSession(session: SettingsSession) {
  let source: StudioAttentionSource | null = null;
  let notify: (() => void) | null = null;
  return {
    current: () => source,
    subscribe(listener: () => void) {
      notify = listener;
      return () => { if (notify === listener) notify = null; };
    },
    start() {
      if (!session.isCurrent()) return;
      const lifetime = new AbortController();
      source = { ownerKey: session.key, signal: lifetime.signal, port: webAttentionPort(session) };
      notify?.();
      return () => {
        source = null;
        lifetime.abort();
        notify?.();
      };
    },
  };
}

const readUnavailable = () => null;
const subscribeUnavailable = () => () => undefined;

/** Owner history is account-wide. Web attaches no mutation until exact live-row authority exists. */
export function useWebStudioAttention(session?: SettingsSession) {
  const binding = useMemo(() => session ? bindWebAttentionSession(session) : null, [session]);
  useLayoutEffect(() => binding?.start(), [binding]);
  const source = useSyncExternalStore(binding?.subscribe ?? subscribeUnavailable, binding?.current ?? readUnavailable, readUnavailable);
  return useStudioAttention(source);
}
