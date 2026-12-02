import { discardProviderBody, readProviderJson, withinProviderDeadline } from "./bounded-provider-json.js";
import { FIGMA_REST_PRESET } from "@matrix-os/contracts/figma-integration";

export class FigmaConnectionError extends Error {
  constructor(
    readonly code: "invalid" | "conflict" | "unavailable" | "provider" | "expired" | "rejected" | "account_mismatch" | "forbidden" | "rate_limited",
    readonly status?: 403 | 429,
    readonly headers?: Readonly<Record<string, string>>,
  ) {
    super("Figma connection unavailable");
    this.name = "FigmaConnectionError";
  }
}

export async function requestFigma(input: {
  url: URL;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  fetcher?: typeof fetch;
  maxBytes: number;
}): Promise<unknown> {
  if (input.url.origin !== new URL(FIGMA_REST_PRESET.url).origin || !input.url.pathname.startsWith("/v1/")
    || input.url.username || input.url.password || input.url.hash) throw new FigmaConnectionError("invalid");
  const signal = AbortSignal.timeout(10_000);
  const response = await withinProviderDeadline(() => (input.fetcher ?? fetch)(input.url, {
    method: input.method, headers: { Accept: "application/json", ...input.headers }, body: input.body, redirect: "error", signal,
  }), signal, () => new FigmaConnectionError("provider"));
  const length = response.headers.get("content-length");
  if (!response.ok || !response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > input.maxBytes))) {
    discardProviderBody(response.body);
    if (response.status === 401) throw new FigmaConnectionError("expired");
    if (input.url.pathname.startsWith("/v1/files/")) {
      if (response.status === 403) throw new FigmaConnectionError("forbidden", 403);
      if (response.status === 429) {
        const retryAfter = response.headers.get("retry-after");
        const headers = retryAfter && /^[1-9]\d{0,8}$/.test(retryAfter) ? { "retry-after": retryAfter } : undefined;
        throw new FigmaConnectionError("rate_limited", 429, headers);
      }
    }
    if (response.status === 400 && input.url.pathname === "/v1/oauth/refresh") throw new FigmaConnectionError("rejected");
    throw new FigmaConnectionError("provider");
  }
  try {
    return await readProviderJson(response, signal, input.maxBytes);
  } catch (error: unknown) {
    console.warn("[figma] response unavailable", error instanceof Error ? error.name : "unknown");
    throw new FigmaConnectionError("provider");
  }
}
