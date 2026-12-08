import { describe, expect, it, vi } from "vitest";
import { executeIntegrationAction } from "../../packages/gateway/src/integrations/action-execution.js";
import { createNativeGmailClient } from "../../packages/gateway/src/integrations/native-gmail/client.js";
import { OFFICE_READ_ACTIONS, OFFICE_WRITE_ACTIONS } from "../../packages/gateway/src/integrations/office-actions.js";
import { createGuardedPipedreamGmailRequest } from "../../packages/gateway/src/integrations/pipedream-gmail-request.js";
import { createPipedreamClient, type PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { SERVICE_REGISTRY } from "../../packages/gateway/src/integrations/registry.js";
import { googleCollectionActionKinds } from "../../packages/gateway/src/google-data/runtime/collection-action-kinds.js";

/**
 * The Mail actions through the transports production uses (spec 2788 MAIL-*):
 * the native Gmail client and the guarded Pipedream proxy, with only fetch
 * faked. Fault: an action the catalog offers is refused by the transport that
 * carries it, or a transport accepts a request outside the reviewed shapes.
 */

const NATIVE = "gmail_11111111-1111-4111-8111-111111111111";
const PIPEDREAM = "apn_legacy1";
const BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const draft = { to: [{ address: "ana@example.com" }], subject: "Hello", bodyText: "Hi Ana", bodyHtml: "<p>Hi Ana</p>" };

// `at` picks the request that carries the content when the action also checks and tidies the stored draft.
const CASES: Array<{ action: string; params: Record<string, unknown>; method: string; path: string; at?: number }> = [
  { action: "list_threads_query", params: { query: "from:ana", labelIds: ["TRASH"] }, method: "GET", path: "/threads" },
  { action: "get_thread", params: { threadId: "t1" }, method: "GET", path: "/threads/t1" },
  { action: "get_label", params: { labelId: "INBOX" }, method: "GET", path: "/labels/INBOX" },
  { action: "list_drafts", params: { query: "is:draft" }, method: "GET", path: "/drafts" },
  { action: "create_html_draft", params: draft, method: "POST", path: "/drafts" },
  { action: "create_reply_draft", params: { ...draft, threadId: "t1", inReplyTo: "<m1@example.com>" }, method: "POST", path: "/drafts" },
  { action: "update_draft", params: { ...draft, draftId: "r1", expectedMessageId: "m1" }, method: "POST", path: "/drafts", at: 1 },
  { action: "delete_draft", params: { draftId: "r1", expectedMessageId: "m1" }, method: "POST", path: "/messages/m1/trash" },
  { action: "send_draft", params: { ...draft, draftId: "r1", expectedMessageId: "m1" }, method: "POST", path: "/messages/send", at: 1 },
  { action: "batch_modify", params: { messageIds: ["m1", "m2"], addLabelIds: ["TRASH"] }, method: "POST", path: "/messages/batchModify" },
];

function actionDef(action: string) {
  const def = OFFICE_READ_ACTIONS.gmail?.[action] ?? OFFICE_WRITE_ACTIONS.gmail?.[action];
  if (!def) throw new Error(`no ${action}`);
  return def;
}

/** Gmail's own replies: drafts.delete and messages.batchModify answer 204 with no body; the rest answer JSON. */
function reply(url: string, method: string): Response {
  const target = new URL(url);
  const path = target.origin === "https://api.pipedream.com" ? proxiedTarget(url).pathname : target.pathname;
  return method === "DELETE" || path.endsWith("/messages/batchModify") ? new Response(null, { status: 204 }) : Response.json({ id: "ok" });
}

function withDraftVersion(respond: typeof reply, url: string, method: string) {
  const requested = new URL(url).origin === "https://api.pipedream.com" ? proxiedTarget(url) : new URL(url);
  if (method === "GET" && requested.pathname.endsWith("/drafts/r1") && requested.searchParams.get("fields") === "id,message(id,labelIds)") {
    return Response.json({ id: "r1", message: { id: "m1" } });
  }
  return respond(url, method);
}

function nativeClient(respond = reply) {
  const fetcher = vi.fn(async (url: string, init: RequestInit) => withDraftVersion(respond, url, init.method ?? "GET"));
  const legacy = {} as unknown as PipedreamConnectClient;
  const client = createNativeGmailClient({ legacy, oauth: { token: async () => "secret" }, fetcher: fetcher as unknown as typeof fetch });
  return { client, fetcher };
}

function guardedClient(respond = reply) {
  const fetcher = vi.fn(async (url: string, init: RequestInit) => withDraftVersion(respond, url, init.method ?? "GET"));
  const guarded = createGuardedPipedreamGmailRequest({ projectId: "proj", environment: "development", getAccessToken: async () => "pd", fetcher: fetcher as unknown as typeof fetch });
  const via = (method: string) => (opts: never, beforeSend: never, signal?: AbortSignal) => guarded(opts, method, beforeSend, signal);
  const client = { proxyGet: via("GET"), proxyPost: via("POST"), proxyPut: via("PUT"), proxyPatch: via("PATCH"), proxyDelete: via("DELETE") } as unknown as PipedreamConnectClient;
  return { client, fetcher };
}

function run(pipedream: PipedreamConnectClient, accountId: string, action: string, params: Record<string, unknown>) {
  return executeIntegrationAction({
    pipedream, externalUserId: "owner", connection: { pipedream_account_id: accountId, user_id: "user" },
    def: { id: "gmail", actions: {} } as never, actionDef: actionDef(action), serviceId: "gmail", actionId: action, params,
    beforeSend: async () => undefined,
    draftLocks: { acquireDraftLock: async () => true, releaseDraftLock: async () => undefined,
      claimSendAttempt: async () => "claimed", settleSendAttempt: async () => undefined },
  });
}

function proxiedTarget(url: string): URL {
  const encoded = new URL(url).pathname.split("/proxy/")[1]!;
  return new URL(Buffer.from(encoded, "base64url").toString());
}

describe("Mail actions through the native Gmail transport", () => {
  it.each(CASES)("$action reaches Gmail as $method $path", async ({ action, params, method, path, at = -1 }) => {
    const { client, fetcher } = nativeClient();
    await run(client, NATIVE, action, params);
    const [url, init] = fetcher.mock.calls.at(at)!;
    expect(init.method).toBe(method);
    expect(new URL(url).pathname).toBe(`/gmail/v1/users/me${path}`);
  });

  it("preserves repeated label filters and asks for trash on a trash listing", async () => {
    const { client, fetcher } = nativeClient();
    await run(client, NATIVE, "list_threads_query", { labelIds: ["TRASH", "UNREAD"] });
    const query = new URL(fetcher.mock.calls[0]![0]).searchParams;
    expect(query.get("includeSpamTrash")).toBe("true");
    expect(query.getAll("labelIds")).toEqual(["TRASH", "UNREAD"]);
  });
});

// Fault: Gmail applied a label change or discarded a draft, but its empty 204 is read as a failure
// (the owner sees an error and retries); or an empty reply to a send or save is taken as success.
describe.each([
  ["native Gmail", NATIVE, nativeClient],
  ["guarded Pipedream", PIPEDREAM, guardedClient],
] as const)("Gmail's empty replies through the %s transport", (_name, account, transport) => {
  it.each([
    ["batch_modify", { messageIds: ["m1"], removeLabelIds: ["UNREAD"] }],
  ] as const)("%s succeeds on an empty 204", async (action, params) => {
    const { client, fetcher } = transport();
    await expect(run(client, account, action, params)).resolves.toEqual({ data: {} });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["send_draft", { ...draft, draftId: "r1", expectedMessageId: "m1" }],
    ["delete_draft", { draftId: "r1", expectedMessageId: "m1" }],
    ["create_html_draft", draft],
    ["update_draft", { ...draft, draftId: "r1", expectedMessageId: "m1" }],
  ] as const)("%s does not take an empty 204 for success", async (action, params) => {
    const { client } = transport(() => new Response(null, { status: 204 }));
    // Gmail answered a send without the message it took: that send is uncertain, never a plain failure to retry.
    await expect(run(client, account, action, params)).rejects.toThrow(action === "send_draft" ? "may already have been sent" : "Gmail request unavailable");
  });

  it("refuses a 204 that still carries a body", async () => {
    const { client } = transport(() => Object.defineProperty(new Response(null, { status: 204 }), "body", { value: new Response("x").body }));
    await expect(run(client, account, "batch_modify", { messageIds: ["m1"], addLabelIds: ["TRASH"] })).rejects.toThrow("Gmail request unavailable");
  });
});

describe("Mail actions through the guarded Pipedream transport", () => {
  it.each(CASES)("$action reaches Gmail as $method $path", async ({ action, params, method, path, at = -1 }) => {
    const { client, fetcher } = guardedClient();
    await run(client, PIPEDREAM, action, params);
    const [url, init] = fetcher.mock.calls.at(at)!;
    expect(init.method).toBe(method);
    expect(proxiedTarget(url).pathname).toBe(`/gmail/v1/users/me${path}`);
  });

  it("keeps the reply's thread id in the draft body", async () => {
    const { client, fetcher } = guardedClient();
    await run(client, PIPEDREAM, "create_reply_draft", { ...draft, threadId: "t1", inReplyTo: "<m1@example.com>" });
    expect(JSON.parse(String(fetcher.mock.calls[0]![1].body))).toMatchObject({ message: { threadId: "t1" } });
  });
});

// Fault: a legacy account's send has no admission callback, takes the SDK proxy and buffers whatever the provider returns.
describe("the production Pipedream client with no admission callback", () => {
  it("sends a legacy message through the bounded transport", async () => {
    const bytes = Buffer.from(JSON.stringify({ id: "sent1", padding: "x".repeat(4 * 1024 * 1024) }));
    let offset = 0;
    const cancel = vi.fn();
    const proxied = vi.fn(async (_url: URL, _init?: RequestInit) => new Response(new ReadableStream({
      pull(controller) {
        if (offset >= bytes.length) return controller.close();
        controller.enqueue(bytes.subarray(offset, offset += 64 * 1024));
      },
      cancel,
    }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", (async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === "/v1/oauth/token") return Response.json({ access_token: "pd", token_type: "Bearer", expires_in: 3600 });
      if (url.pathname.includes("/proxy/")) return proxied(url, init);
      throw new Error("Unexpected outbound request");
    }) satisfies typeof fetch);
    try {
      const client = await createPipedreamClient({ clientId: "fixture", clientSecret: "fixture", projectId: "proj" });
      const send = client.proxyPost({ externalUserId: "owner", accountId: PIPEDREAM, url: `${BASE}/messages/send`, body: { raw: "aGk" } });
      await expect(send).rejects.toThrow("Gmail request unavailable");
      // The bounded reader stops at its limit; the SDK proxy would have read all four megabytes and returned them.
      expect.soft(cancel).toHaveBeenCalledOnce();
      expect.soft(offset).toBeLessThan(bytes.length);
      const [url, init] = proxied.mock.calls[0]!;
      expect(proxiedTarget(url.href).pathname).toBe("/gmail/v1/users/me/messages/send");
      expect(init).toMatchObject({ method: "POST", redirect: "error", body: JSON.stringify({ raw: "aGk" }) });
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("Gmail transports still refuse what Mail does not need", () => {
  const unsafe: Array<[string, string, Record<string, unknown> | undefined]> = [
    ["PUT", `${BASE}/drafts`, { message: { raw: "YQ" } }],
    ["PUT", `${BASE}/messages/m1`, { message: { raw: "YQ" } }],
    ["DELETE", `${BASE}/messages/m1`, undefined],
    ["DELETE", `${BASE}/drafts/r1?fields=id`, undefined],
    ["GET", `${BASE}/labels/inbox`, undefined],
    ["GET", `${BASE}/threads?includeSpamTrash=false`, undefined],
    // A draft is never deleted for good; discard trashes its message, and only with an empty body.
    ["DELETE", `${BASE}/drafts/r1`, undefined],
    ["POST", `${BASE}/messages/m1/trash`, { ids: ["m2"] }],
    ["POST", `${BASE}/drafts/send/extra`, { id: "r1" }],
    // Gmail cannot write a draft conditionally, so none is consumed (drafts.send) or replaced (drafts.update).
    ["POST", `${BASE}/drafts/send`, { id: "r1", message: { raw: "YQ" } }],
    ["PUT", `${BASE}/drafts/r1`, { message: { raw: "YQ" } }],
    ["PUT", `${BASE}/drafts/send`, { message: { raw: "YQ" } }],
    ["PUT", `${BASE}/drafts/send`, { id: "r1" }],
    ["DELETE", `${BASE}/drafts/send`, undefined],
    // Trash and spam are asked for on the thread listing only, not on a path that merely ends the same way.
    ["GET", `${BASE}/messages/threads?includeSpamTrash=true`, undefined],
    ["GET", `${BASE}/threads/t1?includeSpamTrash=true`, undefined],
    ["GET", `${BASE}/drafts?includeSpamTrash=true`, undefined],
    ["POST", `${BASE}/messages/batchModify?includeSpamTrash=true`, { ids: ["m1"], addLabelIds: ["STARRED"] }],
    // Permanent deletion and raw reads stay out of reach.
    ["POST", `${BASE}/messages/batchDelete`, { ids: ["m1"] }],
    ["POST", `${BASE}/threads/t1/trash`, {}],
    ["DELETE", `${BASE}/threads/t1`, undefined],
    ["DELETE", `${BASE}/labels/Label_1`, undefined],
    ["GET", `${BASE}/drafts/r1`, undefined],
    ["GET", `${BASE}/threads/t1?format=raw`, undefined],
  ];

  it.each(unsafe)("native refuses %s %s", async (method, url, body) => {
    const { client, fetcher } = nativeClient();
    const call = { externalUserId: "owner", accountId: NATIVE, url, ...(body ? { body } : {}) };
    const send = method === "GET" ? client.proxyGet(call) : method === "POST" ? client.proxyPost(call) : method === "PUT" ? client.proxyPut(call) : client.proxyDelete(call);
    await expect(send).rejects.toThrow("Gmail request unavailable");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(unsafe)("guarded Pipedream refuses %s %s", async (method, url, body) => {
    const { client, fetcher } = guardedClient();
    const call = { externalUserId: "owner", accountId: PIPEDREAM, url, ...(body ? { body } : {}) };
    const before = async () => undefined;
    const send = method === "GET" ? client.proxyGet(call as never, before as never) : method === "POST" ? client.proxyPost(call as never, before as never)
      : method === "PUT" ? client.proxyPut(call as never, before as never) : client.proxyDelete(call as never, before as never);
    await expect(send).rejects.toThrow("Gmail request unavailable");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("guarded Pipedream refuses a batch over 100 messages and a draft body with extra fields", async () => {
    const { client, fetcher } = guardedClient();
    const before = (async () => undefined) as never;
    await expect(client.proxyPost({ externalUserId: "owner", accountId: PIPEDREAM, url: `${BASE}/messages/batchModify`,
      body: { ids: Array.from({ length: 101 }, (_, i) => `m${i}`), addLabelIds: ["STARRED"] } } as never, before)).rejects.toThrow();
    await expect(client.proxyPost({ externalUserId: "owner", accountId: PIPEDREAM, url: `${BASE}/drafts`,
      body: { message: { raw: "YQ", labelIds: ["INBOX"] } } } as never, before)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  // Fault: a body the reviewed actions never build gets through, e.g. sending content that was never a stored draft.
  it.each<[string, string, Record<string, unknown>]>([
    ["POST", "drafts/send", { message: { raw: "YQ" } }],
    ["POST", "drafts/send", { id: "r1" }],
    ["PUT", "drafts/r1", { id: "r2", message: { raw: "YQ" } }],
    ["PUT", "drafts/r1", { message: { raw: "YQ", labelIds: ["INBOX"] } }],
    ["PUT", "drafts/r1", { message: { raw: "YQ", threadId: "t/1" } }],
    ["POST", "messages/batchModify", { ids: ["m1"], addLabelIds: ["DRAFT"] }],
    ["POST", "messages/batchModify", { ids: ["m1"], removeLabelIds: ["SENT"] }],
    ["POST", "messages/batchModify", { ids: ["m1"] }],
    ["POST", "messages/batchModify", { ids: [], addLabelIds: ["STARRED"] }],
    ["POST", "messages/batchModify", { ids: ["m1", "m1"], addLabelIds: ["STARRED"] }],
    ["POST", "messages/batchModify", { ids: ["m1"], addLabelIds: ["STARRED"], removeLabelIds: ["STARRED"] }],
    ["POST", "messages/batchModify", { ids: ["m1"], addLabelIds: Array.from({ length: 21 }, (_, i) => `Label_${i}`) }],
  ])("guarded Pipedream refuses the %s %s body %j", async (method, path, body) => {
    const { client, fetcher } = guardedClient();
    const call = { externalUserId: "owner", accountId: PIPEDREAM, url: `${BASE}/${path}`, body } as never;
    const before = (async () => undefined) as never;
    await expect(method === "PUT" ? client.proxyPut(call, before) : client.proxyPost(call, before)).rejects.toThrow("Gmail request unavailable");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Google data consent for the Mail actions", () => {
  // Fault: the consent map throws for a Mail action, so the consent path refuses it before admission.
  it("names the data kinds of every Mail action; drafts that can carry attachments need attachment consent", () => {
    for (const { action } of CASES) expect(googleCollectionActionKinds(action)).toContain("google-derived-context");
    for (const action of ["get_thread", "create_html_draft", "create_reply_draft", "update_draft", "send_draft"]) {
      expect(googleCollectionActionKinds(action)).toContain("gmail-attachments");
    }
    for (const action of ["list_threads_query", "get_label", "list_drafts", "delete_draft", "batch_modify"]) {
      expect(googleCollectionActionKinds(action)).not.toContain("gmail-attachments");
    }
  });

  // Fault: a Gmail action is registered without a consent entry, so the catalog offers what consent refuses.
  it("covers every Gmail action the registry offers", () => {
    for (const action of Object.keys(SERVICE_REGISTRY.gmail!.actions)) {
      expect(googleCollectionActionKinds(action), action).toContain("google-derived-context");
    }
  });
});
