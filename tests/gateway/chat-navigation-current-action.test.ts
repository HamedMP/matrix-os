import { expect, it, vi } from "vitest";
import { sql } from "kysely";
import { CanonicalChatNavigationResponseSchema } from "@matrix-os/contracts";
import { createChatNavigationRepository } from "../../packages/gateway/src/chat/navigation-repository.js";
import { createCanonicalChatRoutes } from "../../packages/gateway/src/chat/routes.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import type { CustomMcpApprovalClient } from "../../packages/gateway/src/chat/custom-mcp-approval-client.js";
import { createClaudeSteerStreamHarness } from "../helpers/claude-steer-stream-harness.js";

it("updates the exact active Chat topic from run state, native edit approval and its resolution", async () => {
  const approvalClient = { verifyIntegrationDecision: vi.fn(async () => true) } as CustomMcpApprovalClient;
  const harness = await createClaudeSteerStreamHarness({ approvalClient });
  try {
    const { owner, chatId, repository, orchestrator } = harness;
    await sql`CREATE TABLE bot_chat_bindings (owner_id TEXT NOT NULL, bot_id TEXT NOT NULL, chat_id TEXT NOT NULL,
      kind TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), removed_at TIMESTAMPTZ)`.execute(repository.kysely);
    const navigation = createChatNavigationRepository(repository.kysely, {
      approvalFileCount: (scope, refs) => orchestrator.pendingApprovalFileCount(scope, refs),
    });
    const service = createCanonicalChatService(repository, { navigation });
    const routes = createCanonicalChatRoutes({ service, getPrincipal: context => ({
      userId: context.req.header("x-test-owner") ?? owner.ownerId, source: "jwt",
    }) });
    const headers = { "X-Matrix-Chat-Current-Action": "1" };
    async function read(requestHeaders: Record<string, string> = headers) {
      const response = await routes.request("/api/chat-navigation", { headers: requestHeaders });
      expect(response.status).toBe(200);
      return CanonicalChatNavigationResponseSchema.parse(await response.json()).items;
    }
    const fixtureRow = async (requestHeaders?: Record<string, string>) => (await read(requestHeaders)).find(row => row.chat.id === chatId);
    expect(await fixtureRow()).not.toHaveProperty("currentAction");
    const { run } = await harness.admit();
    await vi.waitFor(async () => expect((await fixtureRow())?.currentAction).toEqual({ runId: run.id, kind: "running" }));
    expect(await fixtureRow({})).not.toHaveProperty("currentAction");
    expect(await read({ ...headers, "x-test-owner": "other_owner" })).toEqual([]);

    const native = harness.children[0]!;
    native.line({ type: "stream_event", event: {
      type: "content_block_start", index: 0,
      content_block: { type: "tool_use", id: "tool_test_command", name: "Bash", input: { command: "private command" } },
    } });
    await vi.waitFor(async () => {
      const row = await fixtureRow();
      expect(row?.currentAction).toEqual({ runId: run.id, kind: "command" });
      expect(JSON.stringify(row)).not.toContain("private command");
    });
    native.line({ type: "stream_event", event: { type: "content_block_stop", index: 0 } });
    await vi.waitFor(async () => expect((await fixtureRow())?.currentAction).toEqual({ runId: run.id, kind: "running" }));

    const path = "/safe/project/src/private-file.ts";
    native.line({ type: "control_request", request_id: "edit_native", request: {
      subtype: "can_use_tool", tool_name: "Edit", input: { file_path: path, old_string: "before", new_string: "after" },
    } });
    await vi.waitFor(async () => {
      const row = await fixtureRow();
      expect(row?.currentAction).toEqual({ runId: run.id, kind: "approval", fileCount: 1 });
      expect(JSON.stringify(row)).not.toContain(path);
    });
    const approval = (await harness.getDetail()).activities.find(activity => activity.type === "approval.requested");
    if (approval?.type !== "approval.requested") throw new Error("Native pending approval missing");
    expect(orchestrator.pendingApprovalFileCount({ ...owner, ownerId: "other_owner" }, { chatId, runId: run.id, approvalId: approval.approvalId })).toBeUndefined();
    expect(orchestrator.pendingApprovalFileCount(owner, { chatId, runId: run.id, approvalId: "old_approval" })).toBeUndefined();
    const page = await routes.request("/api/chat-navigation/page?group=needsYou", { headers });
    expect(await page.json()).toMatchObject({ items: [{ currentAction: { fileCount: 1 } }] });

    native.line({ type: "control_cancel_request", request_id: "edit_native" });
    await vi.waitFor(async () => expect((await fixtureRow())?.currentAction).toEqual({ runId: run.id, kind: "running" }));
    native.finish();
    await orchestrator.drain();
    expect(await fixtureRow()).not.toHaveProperty("currentAction");
  } finally {
    await harness.close();
  }
}, 20_000);
