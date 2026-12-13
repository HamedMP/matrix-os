import { ownerHttpInputProvenance } from "../../packages/gateway/src/chat/owner-http-input.js";
import {
  CanonicalChatNavigationItemSchema,
  CanonicalChatRunCancellationResponseSchema,
  CanonicalChatRunAdmissionResponseSchema,
  CanonicalChatTurnAdmissionResponseSchema,
  CanonicalChatDetailResponseSchema,
  CanonicalChatListResponseSchema,
  CanonicalChatRecordSchema,
  type CanonicalChatDetailResponse,
  type CanonicalChatListResponse,
  type CanonicalChatRecord,
  type CanonicalCreateChatRequest,
  type CanonicalUpdateChatUserStateRequest,
  type CanonicalUpdateChatTitleRequest,
} from "@matrix-os/contracts";
import { Hono } from "hono";
import { sql } from "kysely";
import { z } from "zod/v4";
import { KyselyPGlite } from "kysely-pglite";
import { describe, expect, it, vi } from "vitest";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import {
  ChatBusyError,
  ChatConflictError,
  ChatProviderInstanceLockedError,
  ChatRunNotAcknowledgeableError,
} from "../../packages/gateway/src/chat/errors.js";
import {
  createCanonicalChatRoutes,
  type CanonicalChatRouteService,
} from "../../packages/gateway/src/chat/routes.js";
import type { ChatOwner } from "../../packages/gateway/src/chat/records.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";

const record: CanonicalChatRecord = {
  chat: {
    id: "chat_route_test",
    ownerScope: { type: "personal", ownerId: "owner_1" },
    title: "Route test",
    lifecycle: "active",
    attention: "none",
    revision: 0,
    messageCount: 0,
    createdAt: "2026-08-25T12:00:00.000Z",
    updatedAt: "2026-08-25T12:00:00.000Z",
  },
};

function routeService(overrides: Partial<CanonicalChatRouteService> = {}): CanonicalChatRouteService {
  return {
    navigationPage: vi.fn(async () => ({ items: [], totalCount: 0 })),
    create: vi.fn(async () => record),
    updateProject: vi.fn(async () => record),
    updateLifecycle: vi.fn(async () => record),
    archiveProjectChats: vi.fn(async () => ({ archivedIds: [], archived: [], skippedIds: [], archivedCount: 0, skippedCount: 0 })),
    updateTitle: vi.fn(async () => record),
    updateLegacyTitle: vi.fn(async () => record),
    updateReadState: vi.fn(async () => record),
    updateUserState: vi.fn(async () => record),
    acknowledgeCompletion: vi.fn(async () => record),
    delete: vi.fn(async () => ({ chatId: record.chat.id, deletedAt: record.chat.updatedAt })),
    list: vi.fn(async () => ({ items: [record] })),
    search: vi.fn(async () => ({ items: [record] })),
    getDetail: vi.fn(async () => ({
      record,
      messages: [],
      turns: [],
      runs: [],
      activities: [],
    })),
    getApprovalOutcome: vi.fn(async () => null),
    admitTurn: vi.fn(async () => {
      throw new Error("not configured");
    }),
    enqueueQueuedTurn: vi.fn(async () => {
      throw new Error("not configured");
    }),
    cancelQueuedTurn: vi.fn(async () => {
      throw new Error("not configured");
    }),
    reorderQueuedTurns: vi.fn(async () => {
      throw new Error("not configured");
    }),
    updateQueuedTurn: vi.fn(async () => {
      throw new Error("not configured");
    }),
    steerQueuedTurn: vi.fn(async () => {
      throw new Error("not configured");
    }),
    steerRun: vi.fn(async () => {
      throw new Error("not configured");
    }),
    cancelRun: vi.fn(async () => {
      throw new Error("not configured");
    }),
    submitInput: vi.fn(async () => { throw new Error("not configured"); }),
    submitApproval: vi.fn(async () => {
      throw new Error("not configured");
    }),
    retryTurn: vi.fn(async () => {
      throw new Error("not configured");
    }),
    ...overrides,
  };
}

function appFor(service: CanonicalChatRouteService) {
  return new Hono().route("/", createCanonicalChatRoutes({
    service,
    getPrincipal: () => ({ userId: "owner_1", source: "jwt" }),
  }));
}

function acknowledge(
  app: ReturnType<typeof appFor>,
  path = "/api/chats/chat_route_test/runs/run_route_completed/acknowledge",
  body: unknown = {},
) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("canonical Chat routes", () => {
  it("treats a scheduler's backing Chat as absent before invoking public reads or mutations", async () => {
    const backingChatId = "chat_routine_0123456789abcdef0123456789abcdef";
    const service = routeService();
    const app = appFor(service);
    for (const [method, suffix] of [["GET", ""], ["POST", "/turns"], ["PATCH", "/title"], ["DELETE", ""]] as const) {
      const response = await app.request(`/api/chats/${backingChatId}${suffix}`, { method });
      expect(response.status).toBe(404);
    }
    const encoded = await app.request(`/api/chats/%63${backingChatId.slice(1)}`);
    expect(encoded.status).toBe(404);
    expect(service.getDetail).not.toHaveBeenCalled();
    expect(service.admitTurn).not.toHaveBeenCalled();
    expect(service.updateTitle).not.toHaveBeenCalled();
    expect(service.delete).not.toHaveBeenCalled();
  });

  it("validates archive and restore requests and derives the owner", async () => {
    const updateLifecycle = vi.fn(async () => record);
    const app = appFor(routeService({ updateLifecycle }));
    const request = (body: unknown) => app.request("/api/chats/chat_route_test/lifecycle", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect((await request({ lifecycle: "archived", baseRevision: 0 })).status).toBe(200);
    expect(updateLifecycle).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" }, "chat_route_test",
      { lifecycle: "archived", baseRevision: 0 },
    );
    expect((await request({ lifecycle: "deleted", baseRevision: 0 })).status).toBe(400);
    expect((await request({ lifecycle: "active", baseRevision: 0, ownerId: "other" })).status).toBe(400);
  });

  it("archives a bounded project ID for the authenticated owner", async () => {
    const archiveProjectChats = vi.fn(async () => ({ archivedIds: [record.chat.id], archived: [{ chatId: record.chat.id, revision: 1 }], skippedIds: [], archivedCount: 1, skippedCount: 0 }));
    const app = appFor(routeService({ archiveProjectChats }));
    const result = await app.request("/api/projects/project_1/chats/archive", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ archivedIds: [record.chat.id], archived: [{ chatId: record.chat.id, revision: 1 }], skippedIds: [], archivedCount: 1, skippedCount: 0 });
    expect(archiveProjectChats).toHaveBeenCalledWith({ type: "personal", ownerId: "owner_1" }, "project_1");
    expect((await app.request("/api/projects/bad%20project/chats/archive", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    })).status).toBe(400);
  });

  it("passes a bounded status page query to the authenticated navigation reader", async () => {
    const navigationPage = vi.fn(async () => ({ items: [], totalCount: 4, nextCursor: "navcur_next" }));
    const app = appFor(routeService({ navigationPage }));
    const result = await app.request("/api/chat-navigation/page?group=working&limit=10");
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ items: [], totalCount: 4, nextCursor: "navcur_next" });
    expect(navigationPage).toHaveBeenCalledWith({ type: "personal", ownerId: "owner_1" }, { group: "working", limit: 10 });
    expect((await app.request("/api/chat-navigation/page?group=project")).status).toBe(400);
    expect((await app.request("/api/chat-navigation/page?group=done&limit=101")).status).toBe(400);
  });

  it("derives personal ownership and creates a Chat through the shared service", async () => {
    const create = vi.fn(async (_owner: ChatOwner, _input: CanonicalCreateChatRequest) => record);
    const service = routeService({ create });

    const response = await appFor(service).request("/api/chats", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientRequestId: "req_route_test",
        title: "Route test",
      }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(record);
    expect(create).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      { clientRequestId: "req_route_test", title: "Route test" },
    );
  });

  it("rejects client-controlled ownership and oversized create bodies", async () => {
    const app = appFor(routeService());
    const invalid = await app.request("/api/chats", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientRequestId: "req_route_test",
        title: "Route test",
        ownerScope: { type: "personal", ownerId: "other_owner" },
      }),
    });
    expect(invalid.status).toBe(400);

    const oversized = await app.request("/api/chats", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientRequestId: "req_route_test",
        title: "x".repeat(97 * 1024),
      }),
    });
    expect(oversized.status).toBe(413);
  });

  it("returns the immutable Provider conflict for a direct API bypass attempt", async () => {
    const admitTurn = vi.fn(async () => {
      throw new ChatProviderInstanceLockedError("chat_route_test");
    });
    const response = await appFor(routeService({ admitTurn })).request(
      "/api/chats/chat_route_test/turns",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientRequestId: "req_route_provider_bypass",
          baseRevision: 1,
          parts: [{ type: "text", text: "switch provider" }],
          selection: { instanceId: "claude_default", model: "claude-opus-5" },
          interactionMode: "default",
          permissionMode: "supervised",
        }),
      },
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: {
        code: "provider_instance_locked",
        safeMessage: "This Chat is already bound to another Provider instance.",
        retryable: false,
        recoveryActions: ["fork_chat", "start_new_chat"],
      },
    });
  });

  it.each([
    {
      path: "/api/chats/chat_route_test/turns",
      body: {
        clientRequestId: "req_spoof_turn",
        baseRevision: 0,
        parts: [{ type: "text", text: "spoof" }],
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
        interactionMode: "default",
        permissionMode: "supervised",
        actorId: "other_user",
      },
    },
    {
      path: "/api/chats/chat_route_test/queued-turns",
      body: {
        clientRequestId: "req_spoof_queue",
        baseRevision: 0,
        parts: [{ type: "text", text: "spoof" }],
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
        interactionMode: "default",
        permissionMode: "supervised",
        purpose: "discussion",
      },
    },
    {
      path: "/api/chats/chat_route_test/runs/run_route/steer",
      body: {
        clientRequestId: "req_spoof_steer",
        expectedTurnId: "cturn_route",
        parts: [{ type: "text", text: "spoof" }],
        actorId: "other_user",
      },
    },
    {
      path: "/api/chats/chat_route_test/runs/run_route/queued-turns/qturn_route/steer",
      body: {
        clientRequestId: "req_spoof_queued_steer",
        baseRevision: 1,
        expectedTurnId: "cturn_route",
        purpose: "discussion",
      },
    },
  ])("rejects client-supplied human identity on $path", async ({ path, body }) => {
    const service = routeService();
    const response = await appFor(service).request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(400);
    expect(service.admitTurn).not.toHaveBeenCalled();
    expect(service.enqueueQueuedTurn).not.toHaveBeenCalled();
    expect(service.steerRun).not.toHaveBeenCalled();
    expect(service.steerQueuedTurn).not.toHaveBeenCalled();
  });

  it("moves a Chat with owner-derived identity and a strict revision-guarded body", async () => {
    const moved = { ...record, projectId: "project_1" };
    const updateProject = vi.fn(async () => moved);
    const app = appFor(routeService({ updateProject }));

    const response = await app.request("/api/chats/chat_route_test/project", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 0, projectId: "project_1" }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(moved);
    expect(updateProject).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      { baseRevision: 0, projectId: "project_1" },
    );

    const invalid = await app.request("/api/chats/chat_route_test/project", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 0, projectId: null, ownerId: "other" }),
    });
    expect(invalid.status).toBe(400);
  });

  it("projects new metadata only for opted-in clients and accepts legacy rename payloads", async () => {
    const modern = { ...record, chat: { ...record.chat, titleVersion: 4, activityAt: record.chat.createdAt } };
    const updateLegacyTitle = vi.fn(async () => modern);
    const app = appFor(routeService({
      list: vi.fn(async () => ({ items: [modern] })),
      getDetail: vi.fn(async () => ({ record: modern, messages: [], turns: [], runs: [], activities: [] })),
      updateLegacyTitle,
    }));
    const oldList = await (await app.request("/api/chats")).json();
    expect(oldList.items[0].chat).not.toHaveProperty("titleVersion");
    expect(oldList.items[0].chat).not.toHaveProperty("activityAt");
    expect(oldList.items[0].chat.updatedAt).toBe(modern.chat.activityAt);
    const newList = await (await app.request("/api/chats", { headers: { "X-Matrix-Chat-Metadata": "1" } })).json();
    expect(newList.items[0]).toEqual(modern);
    const rename = await app.request("/api/chats/chat_route_test/title", { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: 3, title: "Legacy rename" }) });
    expect(rename.status).toBe(200);
    expect(updateLegacyTitle).toHaveBeenCalledWith(expect.anything(), "chat_route_test", { baseRevision: 3, title: "Legacy rename" });
    expect((await rename.json()).chat).not.toHaveProperty("titleVersion");
  });

  it("renames a Chat with owner-derived identity, validation, and a body limit", async () => {
    const renamed = { ...record, chat: { ...record.chat, title: "Release plan", revision: 1 } };
    const updateTitle = vi.fn(async (
      _owner: ChatOwner,
      _chatId: string,
      _input: CanonicalUpdateChatTitleRequest,
    ) => renamed);
    const app = appFor(routeService({ updateTitle }));

    const response = await app.request("/api/chats/chat_route_test/title", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedTitleVersion: 0, title: "  Release plan  " }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(renamed);
    expect(updateTitle).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      { expectedTitleVersion: 0, title: "Release plan" },
    );

    const invalid = await app.request("/api/chats/chat_route_test/title", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedTitleVersion: 0, title: "   " }),
    });
    expect(invalid.status).toBe(400);

    const oversized = await app.request("/api/chats/chat_route_test/title", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedTitleVersion: 0, title: "x".repeat(5 * 1024) }),
    });
    expect(oversized.status).toBe(413);
  });

  it("updates only the authenticated principal's bounded Chat user state", async () => {
    const pinned = {
      ...record,
      chat: {
        ...record.chat,
        userState: { readThroughSeq: 0, pinned: true, muted: false },
      },
    };
    const updateUserState = vi.fn(async (
      _owner: ChatOwner,
      _chatId: string,
      _input: CanonicalUpdateChatUserStateRequest,
    ) => pinned);
    const app = appFor(routeService({ updateUserState }));

    const response = await app.request("/api/chats/chat_route_test/user-state", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(pinned);
    expect(updateUserState).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      { pinned: true },
    );

    const invalid = await app.request("/api/chats/chat_route_test/user-state", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true, ownerId: "other_owner" }),
    });
    expect(invalid.status).toBe(400);

    const oversized = await app.request("/api/chats/chat_route_test/user-state", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true, padding: "x".repeat(5 * 1024) }),
    });
    expect(oversized.status).toBe(413);
  });

  it("acknowledges the authenticated principal's exact completed Run through a strict empty body", async () => {
    const acknowledged = {
      ...record,
      latestSuccessfulCompletion: {
        runId: "run_route_completed",
        completedAt: "2026-08-25T12:02:00.000Z",
        unacknowledged: false,
      },
    };
    const acknowledgeCompletion = vi.fn(async () => acknowledged);
    const response = await acknowledge(appFor(routeService({ acknowledgeCompletion })));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(acknowledged);
    expect(acknowledgeCompletion).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      "run_route_completed",
    );
  });

  it("rejects malformed acknowledgement paths, non-empty bodies, and oversized bodies", async () => {
    const app = appFor(routeService());
    const cases: Array<[string, unknown, number]> = [
      ["/api/chats/not-a-chat/runs/run_route_completed/acknowledge", {}, 400],
      ["/api/chats/chat_route_test/runs/not-a-run/acknowledge", {}, 400],
      ["/api/chats/chat_route_test/runs/run_route_completed/acknowledge", { completedAt: "2026-08-25T12:02:00.000Z" }, 400],
      ["/api/chats/chat_route_test/runs/run_route_completed/acknowledge", { padding: "x".repeat(5 * 1024) }, 413],
    ];
    for (const [path, body, status] of cases) {
      expect((await acknowledge(app, path, body)).status).toBe(status);
    }
  });

  it("returns a safe acknowledgement error without exposing repository details", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await acknowledge(appFor(routeService({
        acknowledgeCompletion: vi.fn(async () => {
          throw new Error("postgres://secret-host/private-owner");
        }),
      })));

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error: {
          code: "service_unavailable",
          safeMessage: "Chat is temporarily unavailable.",
          retryable: true,
          recoveryActions: ["retry"],
        },
      });

      const rejected = await acknowledge(appFor(routeService({
        acknowledgeCompletion: vi.fn(async () => {
          throw new ChatRunNotAcknowledgeableError("chat_route_test", "run_route_completed");
        }),
      })));
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toEqual({
        error: {
          code: "run_unavailable",
          safeMessage: "Only a successful completed Run can be acknowledged.",
          retryable: false,
        },
      });
    } finally {
      errorLog.mockRestore();
    }
  });

  it("deletes an owned Chat with an idempotency key", async () => {
    const remove = vi.fn(async () => ({
      chatId: record.chat.id,
      deletedAt: "2026-08-26T12:00:00.000Z",
    }));
    const response = await appFor(routeService({ delete: remove })).request(
      "/api/chats/chat_route_test?clientRequestId=req_route_delete",
      { method: "DELETE" },
    );

    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      "req_route_delete",
    );
  });

  it("returns safe conflict semantics for stale revisions and active Runs", async () => {
    const stale = appFor(routeService({
      updateProject: vi.fn(async () => {
        throw new ChatConflictError("chat_route_test", 2);
      }),
    }));
    const staleResponse = await stale.request("/api/chats/chat_route_test/project", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, projectId: "project_1" }),
    });
    expect(staleResponse.status).toBe(409);
    expect(await staleResponse.json()).toEqual({
      error: {
        code: "chat_conflict",
        safeMessage: "Chat changed. Refresh and try again.",
        retryable: true,
        recoveryActions: ["retry"],
      },
    });

    const busy = appFor(routeService({
      updateProject: vi.fn(async () => {
        throw new ChatBusyError("chat_route_test");
      }),
    }));
    const busyResponse = await busy.request("/api/chats/chat_route_test/project", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, projectId: null }),
    });
    expect(busyResponse.status).toBe(409);
    expect(await busyResponse.json()).toEqual({
      error: {
        code: "chat_busy",
        safeMessage: "This Chat already has an active Run.",
        retryable: false,
      },
    });
  });

  it("passes bounded filters to list and returns an opaque cursor page", async () => {
    const page: CanonicalChatListResponse = { items: [record], nextCursor: "chatcur_next" };
    const list = vi.fn(async () => page);
    const response = await appFor(routeService({ list })).request(
      "/api/chats?limit=25&lifecycle=active&projectId=project_1&cursor=chatcur_prev",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(page);
    expect(list).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      { limit: 25, lifecycle: "active", projectId: "project_1", cursor: "chatcur_prev" },
    );
  });

  it("projects only root Chats for the Global route", async () => {
    const list = vi.fn(async () => ({ items: [record] }));
    const response = await appFor(routeService({ list })).request(
      "/api/chats?scope=global",
    );

    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      { limit: 50, projectId: null },
    );
  });

  it("searches canonical Chats within the selected route scope", async () => {
    const search = vi.fn(async () => ({ items: [record] }));
    const app = appFor(routeService({ search }));

    const response = await app.request(
      "/api/chats/search?query=release%20plan&limit=10&projectId=project_1",
    );

    expect(response.status).toBe(200);
    expect(search).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      { query: "release plan", limit: 10, projectId: "project_1" },
    );
  });

  it("passes a bounded search cursor to the service", async () => {
    const search = vi.fn(async () => ({ items: [], nextCursor: "chatcur_next" }));
    const app = appFor(routeService({ search }));
    const response = await app.request("/api/chats/search?query=release&limit=20&cursor=chatcur_previous");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [], nextCursor: "chatcur_next" });
    expect(search).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      { query: "release", limit: 20, cursor: "chatcur_previous" },
    );
  });

  it("returns bounded detail and hides other-owner Chats as not found", async () => {
    const detail: CanonicalChatDetailResponse = {
      record,
      messages: [],
      turns: [],
      runs: [],
      activities: [],
    };
    const getDetail = vi.fn(async () => detail);
    const response = await appFor(routeService({ getDetail })).request(
      "/api/chats/chat_route_test?limit=100",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(detail);
    expect(getDetail).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      { limit: 100 },
    );

    const missing = await appFor(routeService({ getDetail: vi.fn(async () => null) }))
      .request("/api/chats/chat_route_test");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      error: {
        code: "chat_not_found",
        safeMessage: "Chat not found.",
        retryable: false,
      },
    });
  });

  it("runs create, list, and detail through the real repository while isolating owners", async () => {
    const pglite = await KyselyPGlite.create();
    const repository = new ChatRepository(pglite.dialect);
    await repository.bootstrap();

    const service = createCanonicalChatService(repository);
    const ownerApp = new Hono().route("/", createCanonicalChatRoutes({
      service,
      getPrincipal: () => ({ userId: "owner_integration", source: "jwt" }),
    }));
    const otherOwnerApp = new Hono().route("/", createCanonicalChatRoutes({
      service,
      getPrincipal: () => ({ userId: "other_owner", source: "jwt" }),
    }));

    try {
      const createdResponse = await ownerApp.request("/api/chats", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientRequestId: "req_gateway_integration",
          title: "Gateway integration",
        }),
      });
      expect(createdResponse.status).toBe(201);
      const created = CanonicalChatRecordSchema.parse(await createdResponse.json());
      expect(created.chat.id).toMatch(/^chat_[a-f0-9]{32}$/);
      expect(created.chat.ownerScope).toEqual({ type: "personal", ownerId: "owner_integration" });

      const listResponse = await ownerApp.request("/api/chats");
      expect(listResponse.status).toBe(200);
      expect(CanonicalChatListResponseSchema.parse(await listResponse.json()).items).toEqual([created]);

      const detailResponse = await ownerApp.request(`/api/chats/${created.chat.id}`);
      expect(detailResponse.status).toBe(200);
      expect(CanonicalChatDetailResponseSchema.parse(await detailResponse.json()).record).toEqual(created);

      expect((await otherOwnerApp.request(`/api/chats/${created.chat.id}`)).status).toBe(404);
    } finally {
      await repository.kysely.destroy();
    }
  });

  it("reopens long Chat history without losing turns across pages", async () => {
    const pglite = await KyselyPGlite.create();
    const repository = new ChatRepository(pglite.dialect);
    const owner = { type: "personal" as const, ownerId: "owner_long_history" };
    const chatId = "chat_long_history";
    const now = "2026-08-25T12:00:00.000Z";
    try {
      await repository.bootstrap();
      await repository.create(owner, { id: chatId, clientRequestId: "req_long_history", title: "Long history" });
      const sequence = Array.from({ length: 106 }, (_, index) => index + 1);
      const parts = sql`${JSON.stringify([{ type: "text", text: "History" }])}::jsonb`;
      await repository.kysely.insertInto("chat_messages").values(sequence.map(seq => ({
        id: `msg_history_${seq}`, chat_id: chatId, seq,
        role: seq > 104 ? "assistant" as const : "user" as const,
        purpose: seq > 104 ? "assistant" as const : "ai_request" as const,
        state: "committed" as const,
        turn_id: `cturn_history_${seq > 104 ? seq - 2 : seq}`, run_id: null,
        parts, byte_count: 7, search_text: "History", created_at: now,
      }))).execute();
      await repository.kysely.insertInto("chat_turns").values(sequence.slice(0, 104).map(seq => ({
        id: `cturn_history_${seq}`, chat_id: chatId, client_request_id: `req_history_${seq}`,
        base_message_seq: seq - 1, input_message_id: `msg_history_${seq}`,
        status: "completed" as const, created_at: now, updated_at: now,
      }))).execute();
      const service = createCanonicalChatService(repository);
      const app = new Hono().route("/", createCanonicalChatRoutes({
        service, getPrincipal: () => ({ userId: owner.ownerId, source: "jwt" }),
      }));
      const url = `/api/chats/${chatId}?limit=200&messageVersion=2`;
      const latest = await app.request(url);
      expect(latest.status).toBe(200);
      const page = CanonicalChatDetailResponseSchema.parse(await latest.json());
      expect(page.messages.map(entry => entry.seq)).toEqual(sequence.slice(4));
      expect(page.turns).toHaveLength(100);
      const latestTurns = new Set(page.turns.map(entry => entry.id));
      expect(page.messages.every(entry => entry.turnId && latestTurns.has(entry.turnId))).toBe(true);
      expect(page.nextCursor).toBeDefined();

      const older = await app.request(`${url}&cursor=${page.nextCursor}`);
      expect(older.status).toBe(200);
      const prior = CanonicalChatDetailResponseSchema.parse(await older.json());
      expect([...prior.messages, ...page.messages].map(entry => entry.seq)).toEqual(sequence);
      expect(prior.turns).toHaveLength(4);
      expect(prior.nextCursor).toBeUndefined();

      const internal = await repository.getDetailPage(owner, chatId, { limit: 200 });
      expect(internal?.messages).toHaveLength(106);
      expect(internal?.turns).toHaveLength(104);
    } finally {
      await repository.kysely.destroy();
    }
  });

  it.each(["existing", "unclaimed"])("keeps an %s scheduler Chat create key private", async (state) => {
    const pglite = await KyselyPGlite.create();
    const repository = new ChatRepository(pglite.dialect);
    const backingChatId = "chat_routine_0123456789abcdef0123456789abcdef";
    const requestId = `req_${backingChatId}`;
    const service = createCanonicalChatService(repository);
    const publicCreate = vi.spyOn(service, "create");
    const app = appFor(service);
    const postChat = (clientRequestId: string, title: string) => app.request("/api/chats", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientRequestId, title }),
    });

    try {
      await repository.bootstrap();
      if (state === "existing") {
        const internal = await repository.create({ type: "personal", ownerId: "owner_1" }, {
          id: backingChatId, clientRequestId: requestId, title: "Private schedule worker",
        });
        expect(internal.chat.id).toBe(backingChatId);
      }

      const rejected = await postChat(requestId, "Public retry");
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toEqual({ error: "Invalid request" });
      expect(publicCreate).not.toHaveBeenCalled();

      const ordinaryKey = `${requestId}_ordinary`;
      const created = await postChat(ordinaryKey, "Ordinary Chat");
      const retried = await postChat(ordinaryKey, "Retried");
      expect(created.status).toBe(201);
      expect(retried.status).toBe(201);
      expect(await retried.json()).toEqual(await created.json());
    } finally {
      await repository.kysely.destroy();
    }
  });

  it("enqueues a bounded next Turn through an explicit owner-derived route", async () => {
    const queuedAt = "2026-08-31T09:00:00.000Z";
    const queued = {
      queuedTurn: {
        id: "qturn_route",
        chatId: "chat_route_test",
        clientRequestId: "req_route_queue",
        position: 1,
        parts: [{ type: "text", text: "run this next" }],
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
        interactionMode: "default",
        permissionMode: "supervised",
        createdAt: queuedAt,
        updatedAt: queuedAt,
      },
      queueDepth: 1,
    };
    const enqueueQueuedTurn = vi.fn(async () => queued);
    const service = routeService() as CanonicalChatRouteService & {
      enqueueQueuedTurn: typeof enqueueQueuedTurn;
    };
    service.enqueueQueuedTurn = enqueueQueuedTurn;

    const response = await appFor(service).request(
      "/api/chats/chat_route_test/queued-turns",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientRequestId: "req_route_queue",
          baseRevision: 1,
          parts: [{ type: "text", text: "run this next" }],
          selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
          interactionMode: "default",
          permissionMode: "supervised",
        }),
      },
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(queued);
    expect(enqueueQueuedTurn).toHaveBeenCalledWith(
      { userId: "owner_1", source: "jwt" },
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      expect.objectContaining({ clientRequestId: "req_route_queue" }),
      { ...ownerHttpInputProvenance({ userId: "owner_1", source: "jwt" }, { type: "personal", ownerId: "owner_1" }), routineCreationProof: undefined },
    );
  });

  it("cancels one exact queued Turn through an owner-derived bounded DELETE route", async () => {
    const cancelQueuedTurn = vi.fn(async () => ({
      queuedTurnId: "qturn_route_cancel",
      queueDepth: 1,
      cancellation: "cancelled" as const,
    }));
    const service = routeService() as CanonicalChatRouteService & {
      cancelQueuedTurn: typeof cancelQueuedTurn;
    };
    service.cancelQueuedTurn = cancelQueuedTurn;

    const response = await appFor(service).request(
      "/api/chats/chat_route_test/queued-turns/qturn_route_cancel",
      {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientRequestId: "req_route_queue_cancel",
          baseRevision: 3,
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      queuedTurnId: "qturn_route_cancel",
      queueDepth: 1,
      cancellation: "cancelled",
    });
    expect(cancelQueuedTurn).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      "qturn_route_cancel",
      { clientRequestId: "req_route_queue_cancel", baseRevision: 3 },
    );
  });

  it("reorders the complete queued Turn set through an owner-derived bounded route", async () => {
    const reorderedAt = "2026-08-31T09:10:00.000Z";
    const queuedTurns = ["qturn_route_second", "qturn_route_first"].map((id, index) => ({
      id,
      chatId: "chat_route_test",
      clientRequestId: `req_${id}`,
      position: index + 1,
      parts: [{ type: "text" as const, text: id }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
      createdAt: reorderedAt,
      updatedAt: reorderedAt,
    }));
    const reorderQueuedTurns = vi.fn(async () => ({ queuedTurns }));
    const service = routeService() as CanonicalChatRouteService & {
      reorderQueuedTurns: typeof reorderQueuedTurns;
    };
    service.reorderQueuedTurns = reorderQueuedTurns;

    const response = await appFor(service).request(
      "/api/chats/chat_route_test/queued-turns/order",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientRequestId: "req_route_queue_reorder",
          baseRevision: 3,
          queuedTurnIds: ["qturn_route_second", "qturn_route_first"],
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ queuedTurns });
    expect(reorderQueuedTurns).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      expect.objectContaining({
        clientRequestId: "req_route_queue_reorder",
        queuedTurnIds: ["qturn_route_second", "qturn_route_first"],
      }),
    );
  });

  it("edits one queued Turn through an owner-derived bounded PATCH route", async () => {
    const updatedAt = "2026-08-31T09:11:00.000Z";
    const queuedTurn = {
      id: "qturn_route_edit",
      chatId: "chat_route_test",
      clientRequestId: "req_route_original",
      position: 1,
      parts: [{ type: "text" as const, text: "edited queued message" }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
      createdAt: updatedAt,
      updatedAt,
    };
    const updateQueuedTurn = vi.fn(async () => ({ queuedTurn }));
    const service = routeService() as CanonicalChatRouteService & {
      updateQueuedTurn: typeof updateQueuedTurn;
    };
    service.updateQueuedTurn = updateQueuedTurn;

    const response = await appFor(service).request(
      "/api/chats/chat_route_test/queued-turns/qturn_route_edit",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientRequestId: "req_route_queue_edit",
          baseRevision: 3,
          parts: [{ type: "text", text: "edited queued message" }],
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ queuedTurn });
    expect(updateQueuedTurn).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      "qturn_route_edit",
      expect.objectContaining({
        clientRequestId: "req_route_queue_edit",
        baseRevision: 3,
      }),
    );
  });

  it("promotes one queued Turn to same-Run steering through a bounded route", async () => {
    const message = {
      id: "msg_route_queued_steer",
      chatId: "chat_route_test",
      seq: 2,
      role: "user" as const,
      state: "committed" as const,
      turnId: "cturn_route",
      runId: "run_route",
      parts: [{ type: "text" as const, text: "steer queued now" }],
      createdAt: "2026-08-31T09:12:00.000Z",
    };
    const steered = {
      runId: "run_route",
      turnId: "cturn_route",
      message,
      steering: "accepted" as const,
    };
    const steerQueuedTurn = vi.fn(async () => steered);
    const service = routeService() as CanonicalChatRouteService & {
      steerQueuedTurn: typeof steerQueuedTurn;
    };
    service.steerQueuedTurn = steerQueuedTurn;

    const response = await appFor(service).request(
      "/api/chats/chat_route_test/runs/run_route/queued-turns/qturn_route_steer/steer",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientRequestId: "req_route_queued_steer",
          baseRevision: 4,
          expectedTurnId: "cturn_route",
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(steered);
    expect(steerQueuedTurn).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      "run_route",
      "qturn_route_steer",
      expect.objectContaining({ clientRequestId: "req_route_queued_steer", baseRevision: 4 }),
    );
  });

  it("admits and cancels a Run through strict owner-derived routes", async () => {
    const admission = CanonicalChatTurnAdmissionResponseSchema.parse({
      record: {
        ...record,
        chat: {
          ...record.chat,
          revision: 1,
          messageCount: 1,
          currentSelection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
        },
        providerBinding: {
          driverKind: "codex",
          instanceId: "codex_default",
          lockedAtTurnId: "cturn_route",
        },
        activeRun: { runId: "run_route", turnId: "cturn_route", status: "accepted" },
      },
      message: {
        id: "msg_route",
        chatId: record.chat.id,
        seq: 1,
        role: "user",
        state: "committed",
        turnId: "cturn_route",
        parts: [{ type: "text", text: "ship it" }],
        createdAt: "2026-08-26T00:00:00.000Z",
      },
      turn: {
        id: "cturn_route",
        chatId: record.chat.id,
        clientRequestId: "req_route_turn",
        baseMessageSeq: 0,
        inputMessageId: "msg_route",
        status: "accepted",
        createdAt: "2026-08-26T00:00:00.000Z",
        updatedAt: "2026-08-26T00:00:00.000Z",
      },
      run: {
        id: "run_route",
        chatId: record.chat.id,
        turnId: "cturn_route",
        attempt: 1,
        driverKind: "codex",
        instanceId: "codex_default",
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
        interactionMode: "default",
        permissionMode: "supervised",
        status: "accepted",
        historyBoundarySeq: 0,
        capabilitySnapshot: {
          revision: "catalog_route",
          rootChat: true,
          attachments: ["file"],
          resources: ["file", "folder", "project"],
          tools: [],
          approvals: true,
          userInput: true,
          resume: true,
          cancellation: true,
          worktrees: "optional",
          interactionModes: ["default"],
          permissionModes: ["supervised"],
        },
        createdAt: "2026-08-26T00:00:00.000Z",
        updatedAt: "2026-08-26T00:00:00.000Z",
      },
      admission: "accepted",
    });
    const cancellation = CanonicalChatRunCancellationResponseSchema.parse({
      run: {
        ...admission.run,
        status: "aborted",
        outcome: "aborted",
        startedAt: "2026-08-26T00:00:00.000Z",
        completedAt: "2026-08-26T00:01:00.000Z",
        updatedAt: "2026-08-26T00:01:00.000Z",
      },
      cancellation: "aborted",
    });
    const admitTurn = vi.fn(async () => admission);
    const cancelRun = vi.fn(async () => cancellation);
    const retryAdmission = CanonicalChatRunAdmissionResponseSchema.parse({
      record: admission.record,
      turn: admission.turn,
      run: { ...admission.run, id: "run_route_retry", attempt: 2 },
      admission: "accepted",
    });
    const retryTurn = vi.fn(async () => retryAdmission);
    const app = appFor(routeService({ admitTurn, cancelRun, retryTurn }));

    const accepted = await app.request("/api/chats/chat_route_test/turns", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientRequestId: "req_route_turn",
        baseRevision: 0,
        parts: [{ type: "text", text: "ship it" }],
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
        interactionMode: "default",
        permissionMode: "supervised",
      }),
    });
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual(admission);
    expect(admitTurn).toHaveBeenCalledWith(
      { userId: "owner_1", source: "jwt" },
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      expect.objectContaining({ clientRequestId: "req_route_turn" }),
      { ...ownerHttpInputProvenance({ userId: "owner_1", source: "jwt" }, { type: "personal", ownerId: "owner_1" }), previewTurnProof: undefined },
    );

    const cancelled = await app.request("/api/chats/chat_route_test/runs/run_route/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientRequestId: "req_route_cancel" }),
    });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual(cancellation);
    expect(cancelRun).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      "run_route",
      { clientRequestId: "req_route_cancel" },
    );

    const retried = await app.request("/api/chats/chat_route_test/turns/cturn_route/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientRequestId: "req_route_retry", baseRevision: 2 }),
    });
    expect(retried.status).toBe(202);
    expect(await retried.json()).toEqual(retryAdmission);
    expect(retryTurn).toHaveBeenCalledWith(
      { userId: "owner_1", source: "jwt" },
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      "cturn_route",
      { clientRequestId: "req_route_retry", baseRevision: 2 },
    );
  });

  it("steers only the exact active Run through an explicit owner-derived route", async () => {
    const steeredAt = "2026-08-31T09:30:00.000Z";
    const steered = {
      runId: "run_route",
      turnId: "cturn_route",
      message: {
        id: "msg_steer_route",
        chatId: "chat_route_test",
        seq: 2,
        role: "user",
        state: "committed",
        turnId: "cturn_route",
        runId: "run_route",
        parts: [{ type: "text", text: "focus on the failing test" }],
        createdAt: steeredAt,
      },
      steering: "accepted",
    };
    const steerRun = vi.fn(async () => steered);
    const service = routeService({ steerRun });

    const response = await appFor(service).request(
      "/api/chats/chat_route_test/runs/run_route/steer",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientRequestId: "req_route_steer",
          expectedTurnId: "cturn_route",
          parts: [{ type: "text", text: "focus on the failing test" }],
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(steered);
    expect(steerRun).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      "run_route",
      expect.objectContaining({
        clientRequestId: "req_route_steer",
        expectedTurnId: "cturn_route",
      }),
    );
  });

  it("submits bounded input using the authenticated owner and validates the body", async () => {
    const submitInput = vi.fn(async () => ({ requestId: "input_color", submission: "accepted" as const }));
    const app = appFor(routeService({ submitInput }));
    const path = "/api/chats/chat_route_test/runs/run_route/inputs/input_color";
    const payload = { clientRequestId: "req_input", structuredAnswers: { color: ["Red"] } };
    const request = (body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await request(payload)).status).toBe(200);
    expect(submitInput).toHaveBeenCalledWith({ type: "personal", ownerId: "owner_1" }, "chat_route_test", "run_route", "input_color", payload);
    expect((await request({ clientRequestId: "req_empty" })).status).toBe(400);
    expect((await request({ clientRequestId: "req_large", answer: "x".repeat(41 * 1024) })).status).toBe(413);
    expect(submitInput).toHaveBeenCalledTimes(1);
  });

  it("submits a bounded approval decision for the authenticated owner's active Run", async () => {
    const submitApproval = vi.fn(async () => ({
      approvalId: "appr_command",
      decision: "approve_for_session" as const,
      submission: "accepted" as const,
    }));
    const service = routeService() as CanonicalChatRouteService & {
      submitApproval: typeof submitApproval;
    };
    service.submitApproval = submitApproval;

    const response = await appFor(service).request(
      "/api/chats/chat_route_test/runs/run_route/approvals/appr_command",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientRequestId: "req_route_approval",
          decision: "approve_for_session",
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      approvalId: "appr_command",
      decision: "approve_for_session",
      submission: "accepted",
    });
    expect(submitApproval).toHaveBeenCalledWith(
      { type: "personal", ownerId: "owner_1" },
      "chat_route_test",
      "run_route",
      "appr_command",
      { clientRequestId: "req_route_approval", decision: "approve_for_session" },
      {},
    );
  });
});


describe("Chat import source wire compatibility", () => {
  const imported = { ...record, importSource: { harness: "claude" as const } };
  const { ownerScope: _owner, ...navigationChat } = record.chat;
  const navigationItem = CanonicalChatNavigationItemSchema.parse({ chat: navigationChat,
    importSource: imported.importSource, readState: { version: 0, unread: false, markedUnread: false, latestIncomingSeq: 0, readThroughSeq: 0 },
    classification: { kind: "ordinary" }, persistence: "personal" });
  const app = appFor(routeService({ list: async () => ({ items: [imported] }), search: async () => ({ items: [imported] }),
    getDetail: async () => ({ record: imported, messages: [], turns: [], runs: [], activities: [] }),
    updateTitle: async () => imported, updateLegacyTitle: async () => imported,
    navigation: async () => ({ version: 1, items: [navigationItem], truncated: false }) }));
  it.each(["/api/chats", "/api/chats/search?query=test", "/api/chats/chat_route_test", "/api/chat-navigation?version=1"])("keeps %s compatible and requires explicit source opt-in", async path => {
    for (const version of [undefined, "1"]) {
      const url = path + (version ? `${path.includes("?") ? "&" : "?"}importSourceVersion=${version}` : "");
      const response = await app.request(url);
      expect(response.status).toBe(200);
      const body = await response.json();
      const item = body.items?.[0] ?? body.record;
      if (version) expect(item.importSource).toEqual(imported.importSource);
      else {
        expect(item).not.toHaveProperty("importSource");
        const schema = body.items && path.includes("navigation") ? CanonicalChatNavigationItemSchema : CanonicalChatRecordSchema;
        const { importSource: _source, ...legacyShape } = schema.shape;
        expect(z.strictObject(legacyShape).safeParse(item).success).toBe(true);
      }
    }
  });
  it("accepts navigation header opt-in without extending old strict queries", async () => {
    const response = await app.request("/api/chat-navigation?version=1", { headers: { "X-Matrix-Chat-Import-Source": "1" } });
    expect(response.status).toBe(200);
    expect((await response.json()).items[0].importSource).toEqual(imported.importSource);
  });
  it("projects mutation records and rejects unknown source versions", async () => {
    const response = await app.request("/api/chats/chat_route_test/title", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "renamed", baseRevision: 0 }) });
    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty("importSource");
    expect((await app.request("/api/chats?importSourceVersion=2")).status).toBe(400);
    expect((await app.request("/api/chat-navigation?version=1&importSourceVersion=2")).status).toBe(400);
  });
});
