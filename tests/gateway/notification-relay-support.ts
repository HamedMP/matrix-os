import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { vi } from "vitest";

export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
export const RELAY_HANDLE = "relay-test";
export const RELAY_BEARER = "a".repeat(64);

export const phoneHash = (identity: string) => createHash("sha256").update(identity, "utf8").digest("hex");

export interface RelayRequest { method: string; path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }
export interface RelayReply { status: number; body?: unknown; raw?: string; headers?: Record<string, string>; hang?: boolean }

/** A local HTTP server standing in for the platform's `/internal/containers/:handle/notifications/*` relay. */
export async function startFakeRelay() {
  const requests: RelayRequest[] = [];
  const replies: RelayReply[] = [];
  let fallback: RelayReply = { status: 503 };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []; // One test request at a time, at most a few KiB.
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      requests.push({ method: request.method ?? "", path: request.url ?? "", headers: request.headers,
        body: text ? JSON.parse(text) as Record<string, unknown> : {} });
      const reply = replies.shift() ?? fallback;
      if (reply.hang) return;
      response.writeHead(reply.status, { "content-type": "application/json", ...reply.headers });
      response.end(reply.raw ?? (reply.body === undefined ? "" : JSON.stringify(reply.body)));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    reply(...next: RelayReply[]) { replies.push(...next); },
    otherwise(reply: RelayReply) { fallback = reply; },
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

export type ExpoMessage = { to: string; data: Record<string, unknown> } & Record<string, unknown>;

/** Intercepts only the Expo Push API (the gateway's direct channel); every other request reaches the network stack. */
export function interceptExpo() {
  const batches: ExpoMessage[][] = [];
  const realFetch = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== EXPO_PUSH_URL) return realFetch(input, init);
    const messages = JSON.parse(String(init?.body)) as ExpoMessage[];
    batches.push(messages);
    return Response.json({ data: messages.map(() => ({ status: "ok" })) });
  });
  return { batches, spy, messages: () => batches.flat() };
}
