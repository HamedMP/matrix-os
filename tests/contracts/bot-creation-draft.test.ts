import { expect, it } from "vitest";
import { BotCreationSnapshotSchema, BotSetupQuestionSchema, BotCreationDraftSchema, BotCreationDraftPatchSchema, BotSavedSettingsPatchSchema, CanonicalChatRunActivitySchema, CanonicalCreateChatTurnRequestSchema, BotToolRequestSchema, projectChatBotCreationResponse, projectChatBotCreationFrame, chatBotCreationVersionUrl } from "@matrix-os/contracts";
import type { CanonicalChatTransportFrame } from "@matrix-os/contracts";

const snapshot = { sessionId: "creation_test", draftRevision: 0, seed: { kind: "scratch" }, draft: { name: "", description: "", instructions: "", selection: null } };
it("accepts incomplete bounded drafts and lossless options, recipe removal and executor intent", () => {
  expect(BotCreationSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  const draft = { ...snapshot.draft, selection: { instanceId: "matrix_pi_default", model: "test", options: [{ id: "account", value: "exact" }] }, recipe: null, taskExecutor: { connectionId: "claude_code_tasks", model: null }, coordinatorInstanceId: "matrix_pi_default" };
  expect(BotCreationSnapshotSchema.parse({ ...snapshot, draft }).draft).toEqual(draft);
});
it("rejects unknown authority, schedules, oversized bytes and labeling elevation in model patches", () => {
  for (const extra of [{ ownerId: "other" }, { grants: [] }, { schedule: "daily" }, { recipeRef: { id: "x" } }]) {
    expect(BotCreationSnapshotSchema.safeParse({ ...snapshot, draft: { ...snapshot.draft, ...extra } }).success).toBe(false);
  }
  expect(BotCreationSnapshotSchema.safeParse({ ...snapshot, draft: { ...snapshot.draft, instructions: "😀".repeat(8_000) } }).success).toBe(false);
  expect(BotCreationDraftPatchSchema.safeParse({ recipe: { skills: [], integrations: [], output: "", jevInboxLabeling: true } }).success).toBe(false);
  expect(BotCreationSnapshotSchema.safeParse({ ...snapshot, draft: { ...snapshot.draft, recipe: { skills: [], integrations: [], output: "", jevInboxTriage: { ownerId: "other" } } } }).success).toBe(false);
  // Each text field is individually within its limit, but JSON escaping can exceed the envelope cap.
  const oversized = { ...snapshot, draft: { ...snapshot.draft, instructions: "\0".repeat(8_000),
    selection: { instanceId: "matrix_pi_default", model: "test", options: Array.from({ length: 32 }, (_, index) => ({ id: `opt${index}${"x".repeat(74)}`, value: "v".repeat(160) })) },
    recipe: { skills: Array.from({ length: 8 }, (_, index) => `skill${index}${"x".repeat(150)}`), integrations: Array.from({ length: 8 }, (_, index) => ({ service: `service${index}`, accountLabel: "\0".repeat(100) })), output: "\0".repeat(1_000) } } };
  expect(BotCreationDraftSchema.safeParse(oversized.draft).success).toBe(true);
  expect(BotCreationSnapshotSchema.safeParse(oversized).success).toBe(false);
  for (const patch of [{}, { selection: { instanceId: "matrix_pi_default", model: "different" } }, { coordinatorInstanceId: "new" },
    { taskExecutor: { connectionId: "claude_code_tasks", model: null } }]) {
    expect(BotCreationDraftPatchSchema.safeParse(patch).success).toBe(false);
  }
});
it("validates the real turn snapshot and strictly advertised broker patch", () => {
  const input = { clientRequestId: "req_create", baseRevision: 0, parts: [{ type: "text", text: "draft a planner" }], selection: { instanceId: "matrix_pi_default", model: "test" }, interactionMode: "default", permissionMode: "supervised", botCreation: snapshot };
  expect(CanonicalCreateChatTurnRequestSchema.parse(input).botCreation).toEqual(snapshot);
  expect(BotToolRequestSchema.parse({ toolCallId: "draft_tool", capability: "bot.creation.propose", args: { patch: { name: "Planner" } } }).capability).toBe("bot.creation.propose");
  expect(BotToolRequestSchema.safeParse({ toolCallId: "draft_tool", capability: "bot.creation.propose", args: { patch: { name: "Planner" }, ownerId: "other" } }).success).toBe(false);
});

it("keeps new setup questions compact while reopening older saved suggestions without truncation", () => {
  const question = { question: "Which customers do you support?", suggestedReplies: ["New customers", "Returning customers"] };
  const request = (args: typeof question) => BotToolRequestSchema.safeParse({ toolCallId: "ask_setup", capability: "bot.creation.propose", args }).success;
  expect(request(question)).toBe(true);
  const longer = { ...question, question: "Tell me more. ".repeat(12) + "What should I do?" };
  expect(request(longer)).toBe(false);
  expect(request({ ...question, suggestedReplies: ["A".repeat(60), "Existing customers"] })).toBe(false);
  expect(request({ ...question, question: "Here are the current settings.\nWhich customers do you support?" })).toBe(false);
  const stored = { ...longer, proposalId: "proposal_previous", sessionId: "setup_previous", baseDraftRevision: 0 };
  expect(BotSetupQuestionSchema.parse(stored)).toEqual(stored);
});

const wireSnapshot = BotCreationSnapshotSchema.parse({ sessionId: "creation_wire", draftRevision: 0, seed: { kind: "scratch" }, draft: { name: "", description: "", instructions: "", selection: null } });
const proposal = { type: "bot.draft.proposed", proposalId: "proposal_wire", sessionId: wireSnapshot.sessionId, baseDraftRevision: 0, patch: { name: "Planner" }, id: "activity_wire", chatId: "chat_wire", runId: "run_wire", occurredAt: "2026-10-14T00:00:00.000Z" };
const context = { version: 1, requestHash: "a".repeat(64), chats: [], botCreation: wireSnapshot };
it("accepts a bounded standing review policy only for a saved Agent settings proposal", () => {
  const patch = { slackReviewPolicy: "Use the linked Slack discussion to identify the PR and review privately." };
  expect(BotSavedSettingsPatchSchema.parse(patch)).toEqual(patch);
  expect(BotSavedSettingsPatchSchema.parse({ slackReviewPolicy: null })).toEqual({ slackReviewPolicy: null });
  for (const slackReviewPolicy of ["", "   ", "x".repeat(2_001), { repository: "owner/repo" }]) {
    expect(BotSavedSettingsPatchSchema.safeParse({ slackReviewPolicy }).success).toBe(false);
  }
  expect(BotCreationDraftPatchSchema.safeParse(patch).success).toBe(false);
  expect(BotToolRequestSchema.parse({ toolCallId: "settings", capability: "bot.settings.propose", args: { patch } }))
    .toMatchObject({ args: { patch } });
  expect(CanonicalChatRunActivitySchema.parse({ ...proposal, sessionId: "bot_reviewer01", baseDraftRevision: 1, patch }))
    .toMatchObject({ patch });
});
it("strips proposal and admitted draft context for released strict clients in every response position", () => {
  const detail = { runs: [{ context }], activities: [proposal], messages: [{ parts: [{ type: "text", text: "botCreation" }] }] };
  const value = projectChatBotCreationResponse(detail, "0");
  expect(value.activities).toEqual([]); expect(value.runs[0]?.context).not.toHaveProperty("botCreation");
  expect(value.messages).toEqual(detail.messages); expect(detail.runs[0]?.context).toHaveProperty("botCreation");
  for (const key of ["run", "queuedTurn"]) expect(projectChatBotCreationResponse({ [key]: { context } }, "0")[key]?.context).not.toHaveProperty("botCreation");
  expect(projectChatBotCreationResponse(detail, "1")).toEqual(detail);
});
it("projects live/replay content frames identically and current URL composition opts in", () => {
  const frame = { type: "chat.content", event: { cursor: 1 }, content: { runs: [{ context }], activities: [proposal] } } as unknown as CanonicalChatTransportFrame;
  expect(projectChatBotCreationFrame(frame, "0")).toMatchObject({ content: { activities: [], runs: [{ context: { chats: [] } }] } });
  expect(projectChatBotCreationFrame(frame, "0")).not.toHaveProperty("content.runs.0.context.botCreation");
  expect(projectChatBotCreationFrame(frame, "2")).toEqual(frame);
  expect(chatBotCreationVersionUrl("/api/chats?limit=20")).toContain("&botCreationVersion=3");
});

it("keeps recipe context and structured setup questions on the opted-in wire only", () => {
  const recipeDraft = { ...wireSnapshot, intent: "open", seed: { kind: "recipe", recipeId: "personal-daily-brief", version: "2026-09-27.1" } };
  expect(BotCreationSnapshotSchema.safeParse(recipeDraft).success).toBe(true);
  const event = { type: "bot.setup.question", question: "What should the brief cover?", suggestedReplies: ["Email", "Calendar"] };
  const detail = { runs: [{ context: { ...context, botCreation: recipeDraft } }], activities: [proposal, event] };
  expect(projectChatBotCreationResponse(detail, "2")).toEqual(detail);
  for (const version of ["0", "1"] as const) {
    const result = projectChatBotCreationResponse(detail, version);
    expect(result.runs[0]?.context).not.toHaveProperty("botCreation");
    expect(result.activities).toEqual(version === "1" ? [proposal] : []);
  }
  expect(projectChatBotCreationResponse({ context: { ...context, botCreation: { ...wireSnapshot, intent: "reply" } } }, "1").context.botCreation).toEqual(wireSnapshot);
});


it("exposes connection requests to opted-in clients while keeping released clients compatible", () => {
  const event = { type: "bot.connection.requested", resource: { kind: "integration", service: "linear" } };
  const detail = { activities: [proposal, event] };
  expect(projectChatBotCreationResponse(detail, "2")).toEqual({ activities: [proposal] });
  expect(projectChatBotCreationResponse(detail, "3")).toBe(detail);
});

it("hides an entire saved review proposal from released strict clients", () => {
  const policy = { ...proposal, sessionId: "bot_reviewer01", baseDraftRevision: 1,
    patch: { name: "PR reviewer", slackReviewPolicy: "Review the linked PR." } };
  const detail = { activities: [proposal, policy] };
  expect(projectChatBotCreationResponse(detail, "3")).toEqual({ activities: [proposal] });
  expect(projectChatBotCreationResponse(detail, "3", true)).toBe(detail);
});
