import {
  HerdrDirectComputerIdSchema, HerdrRouteDescriptorSchema, type HerdrRouteDescriptor,
} from "@matrix-os/contracts/herdr-direct";

/** Requests a fresh descriptor from the platform for each direct connection. */
export async function requestHerdrRoute(options: {
  platformUrl: string;
  computerId: string;
  token?: string;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}): Promise<HerdrRouteDescriptor> {
  const computerId = HerdrDirectComputerIdSchema.safeParse(options.computerId);
  if (!computerId.success) throw new Error("invalid_request");
  const url = `${options.platformUrl.replace(/\/+$/, "")}/api/computers/${encodeURIComponent(computerId.data)}/herdr-route`;
  const send = options.fetch ?? globalThis.fetch.bind(globalThis);
  try {
    const deadline = AbortSignal.timeout(10_000);
    const response = await send(url, {
      method: "POST",
      credentials: options.token ? "omit" : "include",
      headers: options.token ? { Authorization: `Bearer ${options.token}` } : undefined,
      redirect: "error",
      cache: "no-store",
      signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
    });
    if (response.status === 403) throw new Error("forbidden");
    if (!response.ok) throw new Error("unavailable");
    const result = HerdrRouteDescriptorSchema.safeParse(await response.json());
    if (result.success) return result.data;
  } catch (error: unknown) {
    if (error instanceof Error && error.message === "forbidden") throw error;
    if (options.signal?.aborted) throw options.signal.reason;
    throw new Error("unavailable");
  }
  throw new Error("unavailable");
}
