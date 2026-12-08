import { createAppCapabilityClient } from "@matrix-os/contracts";
import { describe, expect, it, vi } from "vitest";
import { listMailAccounts } from "../../../../home/apps/_shared/office-accounts/accounts";
import type { ServiceBridge } from "../../../../home/apps/_shared/office-accounts/mail/bridge";
import { createGmailProvider } from "../../../../home/apps/_shared/office-accounts/mail/gmail-provider";
import { emptyDraft, mailAccountId } from "../../../../home/apps/_shared/office-accounts/types/mail";
import { googleCollectionActionKinds } from "../../../../packages/gateway/src/google-data/runtime/collection-action-kinds";
import { executeIntegrationAction } from "../../../../packages/gateway/src/integrations/action-execution";
import { createNativeGmailClient } from "../../../../packages/gateway/src/integrations/native-gmail/client";
import { createBoundedPipedreamGet } from "../../../../packages/gateway/src/integrations/pipedream-bounded-get";
import { createGuardedPipedreamGmailRequest } from "../../../../packages/gateway/src/integrations/pipedream-gmail-request";
import type { PipedreamConnectClient } from "../../../../packages/gateway/src/integrations/pipedream";
import { SERVICE_REGISTRY } from "../../../../packages/gateway/src/integrations/registry";
import { GMAIL_INBOX_LABEL, GMAIL_LABELS, GMAIL_MESSAGE_A1_FULL, GMAIL_THREAD_A_SUMMARY } from "./gmail-fixtures";

const OWNER = "owner";
const NATIVE = "gmail_11111111-1111-4111-8111-111111111111";
const LEGACY = "apn_legacy";
const account = { id: mailAccountId("gmail", "owner@example.com"), provider: "gmail" as const, address: "owner@example.com", displayName: "Owner" };
const full = { ...GMAIL_THREAD_A_SUMMARY, messages: [GMAIL_MESSAGE_A1_FULL, { ...GMAIL_THREAD_A_SUMMARY.messages[1], labelIds: ["DRAFT"] }] };

function fixture(transport: "native" | "guarded Pipedream") {
  const outbound: Array<{ method: string; path: string; query: URLSearchParams; body: unknown }> = [];
  const fetcher: typeof fetch = vi.fn(async (input, init) => {
    const url = new URL(String(input));
    const target = url.origin === "https://api.pipedream.com"
      ? new URL(Buffer.from(url.pathname.split("/proxy/")[1], "base64url").toString())
      : url;
    const path = target.pathname.replace("/gmail/v1/users/me", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    outbound.push({ method, path, query: target.searchParams, body });
    if (path === "/profile") return Response.json({ emailAddress: account.address });
    if (path === "/labels") return Response.json(GMAIL_LABELS);
    if (path === "/labels/INBOX") return Response.json(GMAIL_INBOX_LABEL);
    if (path === "/threads") return Response.json({ threads: [{ id: "18c1a" }] });
    if (path === "/threads/18c1a") return Response.json(target.searchParams.get("fields")?.endsWith(",payload)") ? full : GMAIL_THREAD_A_SUMMARY);
    if (path.startsWith("/threads/extra")) return Response.json({
      id: path.slice(9), messages: [{ id: `${path.slice(9)}a` }, { id: `${path.slice(9)}b` }],
    });
    if (path === "/messages") return Response.json({ messages: [{ id: "m-a1" }] });
    if (path === "/messages/m-a1") return Response.json(GMAIL_MESSAGE_A1_FULL);
    if (path === "/messages/m-a1/attachments/ANGjdJ8") return Response.json({ data: "aGk", size: 2 });
    if (path === "/drafts" && method === "GET") return Response.json({ drafts: [{ id: "original", message: { id: "m-a2" } }] });
    if (path === "/drafts/send") return Response.json({ id: "sent-message" });
    if (path === "/messages/batchModify" || method === "DELETE") return new Response(null, { status: 204 });
    if (path === "/drafts" || path === "/drafts/new-draft") return Response.json({ id: "new-draft", message: { threadId: "18c1a" } });
    throw new Error(`Unexpected fixture request ${method} ${path}`);
  });
  const options = { projectId: "proj", environment: "development" as const, getAccessToken: async () => "synthetic-pd", fetcher };
  const guarded = createGuardedPipedreamGmailRequest(options);
  const legacy: Pick<PipedreamConnectClient, "proxyGet" | "proxyPost" | "proxyPut" | "proxyDelete" | "boundedGmailGet"> = {
    proxyGet: (input, before, signal) => guarded(input, "GET", before!, signal),
    proxyPost: (input, before, signal) => guarded(input, "POST", before!, signal),
    proxyPut: (input, before, signal) => guarded(input, "PUT", before!, signal),
    proxyDelete: (input, before, signal) => guarded(input, "DELETE", before!, signal),
    boundedGmailGet: createBoundedPipedreamGet(options),
  };
  const pipedream = transport === "native"
    ? createNativeGmailClient({ legacy: legacy as PipedreamConnectClient, oauth: { token: async () => "synthetic-google" }, fetcher })
    : legacy as PipedreamConnectClient;
  const connection = { pipedream_account_id: transport === "native" ? NATIVE : LEGACY };
  const scopes = new Map<string, string[]>();
  const bridge = createAppCapabilityClient(async (input) => {
    if (input.kind === "capabilities") return { version: 1, integrations: true, ai: false };
    if (input.kind === "integrations.list") return { services: [{ service: "gmail", account_label: "Work", status: "active" }] };
    if (input.kind !== "integrations.call") throw new Error("Expected integration call");
    const def = SERVICE_REGISTRY[input.service]!;
    expect(input.label).toBe("Work");
    const beforeSend = async () => { scopes.set(input.action, googleCollectionActionKinds(input.action)); };
    return executeIntegrationAction({ pipedream, externalUserId: OWNER, connection, def, actionDef: def.actions[input.action]!,
      serviceId: input.service, actionId: input.action, params: input.params, beforeSend });
  }) as ServiceBridge;
  return { bridge, scopes, outbound, provider: createGmailProvider({ account, label: "Work", bridge }) };
}

describe.each(["native", "guarded Pipedream"] as const)("Mail adapter through %s", (transport) => {
  it("discovers a mailbox, lists and searches threads, reads drafts and loads an attachment", async () => {
    const { bridge, scopes, provider, outbound } = fixture(transport);
    expect(await listMailAccounts(bridge)).toMatchObject([{ address: account.address, label: "Work" }]);
    expect(await provider.listFolders()).toEqual(expect.arrayContaining([expect.objectContaining({ id: "INBOX", unreadCount: 7 })]));
    expect(await provider.listThreads({ folderId: "INBOX", limit: 25 })).toMatchObject({ items: [{ id: "18c1a" }] });
    expect(await provider.search("from:ada@example.com")).toMatchObject({ items: [{ id: "18c1a" }] });
    expect((await provider.getThread("18c1a")).messages).toMatchObject([{ id: "m-a1", bodyText: expect.stringContaining("Thursday") }, { id: "m-a2", draftId: "original" }]);
    expect(await provider.getAttachment("m-a1", "ANGjdJ8")).toMatchObject({ contentBase64: "aGk=", size: 2 });
    expect(await provider.listSentTo("ada@example.com", 2)).toMatchObject([{ id: "m-a1" }]);
    for (const action of ["get_profile", "list_labels", "get_label", "list_threads_query", "get_thread", "list_drafts", "get_attachment", "search"]) {
      expect(scopes.get(action), action).toContain("google-derived-context");
    }
    expect(scopes.get("get_attachment")).toContain("gmail-attachments");
    expect(outbound.some(({ query }) => query.get("q") === "from:ada@example.com")).toBe(true);
  });

  it("persists new, reply and updated drafts, discards them, and sends only the stored draft ID", async () => {
    const { scopes, provider, outbound } = fixture(transport);
    const draft = { ...emptyDraft(), to: [{ address: "ada@example.com" }], subject: "Review", bodyHtml: "<p>Thursday works</p>", bodyText: "Thursday works" };
    const saved = await provider.saveDraft(draft);
    expect(saved.id).toBe("new-draft");
    await provider.saveDraft({ ...draft, inReplyToMessageId: "m-a1", threadId: "18c1a" });
    await provider.saveDraft({ ...saved, bodyText: "Friday works", bodyHtml: "<p>Friday works</p>" });
    expect(outbound.filter(({ path }) => path === "/drafts/send")).toEqual([]);
    await provider.deleteDraft("obsolete");
    await provider.sendDraft(saved.id!);
    expect(outbound.filter(({ method }) => method !== "GET").map(({ method, path }) => [method, path])).toEqual([
      ["POST", "/drafts"], ["POST", "/drafts"], ["PUT", "/drafts/new-draft"], ["DELETE", "/drafts/obsolete"], ["POST", "/drafts/send"],
    ]);
    expect(outbound.at(-1)?.body).toEqual({ id: "new-draft" });
    expect(outbound.filter(({ path }) => path === "/drafts")[1]?.body).toMatchObject({ message: { threadId: "18c1a" } });
    for (const action of ["create_html_draft", "create_reply_draft", "update_draft", "get_message"]) {
      expect(scopes.get(action), action).toContain("gmail-attachments");
    }
    for (const action of ["delete_draft", "send_draft"]) expect(scopes.get(action), action).toContain("google-derived-context");
  });

  it("applies a batch of label changes once and accepts Gmail's empty reply", async () => {
    const { scopes, provider, outbound } = fixture(transport);
    await provider.modifyThreads(["18c1a"], { removeFolders: ["INBOX"], addFolders: ["TRASH"], read: true });
    expect(outbound.filter(({ method }) => method !== "GET")).toMatchObject([
      { method: "POST", path: "/messages/batchModify", body: { ids: ["m-a1", "m-a2"], addLabelIds: ["TRASH"], removeLabelIds: ["INBOX", "UNREAD"] } },
    ]);
    expect(scopes.get("batch_modify")).toContain("google-derived-context");
  });

  it("refuses a selection too large for one Gmail batch before writing any labels", async () => {
    const { provider, outbound } = fixture(transport);
    // Gmail's batch endpoint is limited to 100 message IDs per operation.
    const ids = Array.from({ length: 51 }, (_, index) => `extra${index}`);
    await expect(provider.modifyThreads(ids, { read: true })).rejects.toMatchObject({ code: "not_supported" });
    expect(outbound.some(({ method }) => method === "POST")).toBe(false);
  });
});
