import { useEffect, useState } from "react";
import type { ZodType } from "zod/v4";
import type { HerdrSessionsRequest } from "./herdr-sessions-client.js";

const INVENTORY_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_CHARS = 512 * 1024;

type InventoryResult<T> = { kind: "ready"; data: T } | { kind: "unavailable"; retryable: boolean };

function retryableStatus(status: number) {
  return status === 408 || (status >= 500 && status <= 599);
}

function retryableError(error: unknown) {
  if (!error || typeof error !== "object" || !("name" in error)) return false;
  if ("httpStatus" in error && typeof error.httpStatus === "number") return retryableStatus(error.httpStatus);
  return error.name === "TimeoutError" || error.name === "TypeError";
}

async function fetchInventory<T>(
  request: HerdrSessionsRequest, path: string, schema: ZodType<T>, signal: AbortSignal,
): Promise<InventoryResult<T>> {
  const timeout = AbortSignal.timeout(INVENTORY_TIMEOUT_MS);
  const requestSignal = AbortSignal.any([signal, timeout]);
  try {
    const response = await request(path, { method: "GET", signal: requestSignal });
    requestSignal.throwIfAborted();
    if (!response.ok) return { kind: "unavailable", retryable: retryableStatus(response.status) };
    const text = await response.text();
    requestSignal.throwIfAborted();
    if (text.length <= MAX_RESPONSE_CHARS) {
      const parsed = schema.safeParse(JSON.parse(text));
      if (parsed.success) return { kind: "ready", data: parsed.data };
    }
    return { kind: "unavailable", retryable: false };
  } catch (error: unknown) {
    return { kind: "unavailable", retryable: !signal.aborted && (timeout.aborted || retryableError(error)) };
  }
}

export async function loadTerminalInventory<T>(
  request: HerdrSessionsRequest, path: string, schema: ZodType<T>, signal: AbortSignal,
): Promise<InventoryResult<T>> {
  const result = await fetchInventory(request, path, schema, signal);
  return !signal.aborted && result.kind === "unavailable" && result.retryable ? fetchInventory(request, path, schema, signal) : result;
}

/** Retries only read-only inventory. The owner must still explicitly choose a fresh terminal. */
export function useManagedTerminalInventory<T>(
  request: HerdrSessionsRequest, path: string | null, schema: ZodType<T>, debounceMs = 0,
) {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    request: HerdrSessionsRequest; path: string; attempt: number; result: InventoryResult<T>;
  } | null>(null);
  const current = snapshot?.request === request && snapshot.path === path && snapshot.attempt === attempt ? snapshot.result : null;

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const load = async () => {
      const result = await loadTerminalInventory(request, path, schema, controller.signal);
      if (!controller.signal.aborted) setSnapshot({ request, path, attempt, result });
    };
    const timer = debounceMs ? setTimeout(() => void load(), debounceMs) : undefined;
    if (timer === undefined) void load();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [request, path, schema, attempt, debounceMs]);

  return { result: current, retry: () => setAttempt(value => value + 1) };
}
