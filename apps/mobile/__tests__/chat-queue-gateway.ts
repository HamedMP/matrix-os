import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";

/** What the computer answers to one request: a status and body, or no answer at all. */
export type GatewayAnswer = { status?: number; body?: unknown } | "no_answer";
type Script = GatewayAnswer | ((body: Record<string, unknown>) => GatewayAnswer | Promise<GatewayAnswer>);

export interface SentRequest {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

export const refusal = (code = "chat_conflict", retryable = true): GatewayAnswer => (
  { status: 409, body: { error: { code, safeMessage: "Server words.", retryable } } }
);

/** The answer to a normal message that made the chat into this. */
export const admitted = ({ record, messages, turns, runs }: CanonicalChatDetailResponse): GatewayAnswer => (
  { status: 202, body: { record, message: messages[0], turn: turns[0], run: runs[0], admission: "accepted" } }
);

export const jsonResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300, status, headers: { get: () => null },
  json: async () => body, clone: () => ({ text: async () => JSON.stringify(body), json: async () => body }),
}) as unknown as Response;

/**
 * Stands in for the network: answers each change with the next scripted
 * answer for it, and each read of the chat with `gateway.detail`. A request
 * nobody scripted fails the test.
 */
export function mockChatGateway(detail: CanonicalChatDetailResponse) {
  const scripts = new Map<string, Script[]>();
  const gateway = {
    /** The chat as the computer has it now. */
    detail,
    /** Reads fail, as with no connection. */
    offline: false,
    sent: [] as SentRequest[],
    on(method: string, path: string, ...answers: Script[]) {
      scripts.set(`${method} ${path}`, answers);
    },
  };

  jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^.*\/api\/chats\/[^/]+/, "");
    if (method === "GET" && path === "") {
      if (gateway.offline) throw new TypeError("Network request failed");
      return jsonResponse(gateway.detail);
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    gateway.sent.push({ method, path, body });
    const answers = scripts.get(`${method} ${path}`);
    // The last answer repeats.
    const script = answers && (answers.length > 1 ? answers.shift() : answers[0]);
    if (!script) throw new Error(`Unexpected request: ${method} ${path}`);
    const answer = typeof script === "function" ? await script(body) : script;
    if (answer === "no_answer") throw new TypeError("Network request failed");
    return jsonResponse(answer.body, answer.status);
  });
  return gateway;
}
