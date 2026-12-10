// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConversationTranscript } from "../../desktop/src/renderer/src/components/conversation/transcript";
import { canonicalChatPresentation } from "../../desktop/src/renderer/src/features/chat/canonical-chat-presentation";
import { ROUTED_REVIEW_INSTRUCTION } from "../../packages/gateway/src/bots/slack-summary-run";
import { ChatApp } from "../../shell/src/components/ChatApp";
import { projectCanonicalTranscript } from "../../shell/src/lib/canonical-chat-terminal-notices";
import { createCanonicalProviderCatalogFixture } from "../contracts/fixtures/canonical-chat";
import { nativeScheduledMessageFixture } from "../helpers/native-scheduled-message-fixture";

const slackInstruction = "Summarize the new Slack message in English in this private Chat.";
const slackSummary = "The release task moved to Done.";

vi.mock("@clerk/nextjs", async original => ({ ...await original<typeof import("@clerk/nextjs")>(), useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: ReactNode }) => children }));
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function slackAutomationDetail(state: "running" | "completed" = "completed") {
  const detail = nativeScheduledMessageFixture(state);
  const input = detail.messages[0]!;
  input.role = "user";
  input.purpose = "ai_request";
  input.parts = [{ type: "text", text: slackInstruction }];
  detail.turns[0]!.clientRequestId = `req_slack_summary_${"a".repeat(40)}`;
  detail.runs[0]!.driverKind = "matrix_bot";
  detail.messages[1]!.parts = [{ type: "text", text: slackSummary }];
  return detail;
}

it("renders successful automatic Slack summaries as Agent bubbles without elapsed time in Electron", () => {
  const detail = slackAutomationDetail();
  const run = detail.runs[0]!;
  run.completedAt = new Date(Date.parse(run.startedAt!) + 8_000).toISOString();
  const transcript = () => createElement(ConversationTranscript, { turns: canonicalChatPresentation(detail), callbacks: { copyText: vi.fn() } });
  const view = render(transcript());
  expect(screen.getByText(slackSummary)).toBeTruthy();
  expect(screen.queryByText("Worked for 8s")).toBeNull();
  expect(screen.getByText(slackSummary).closest('[data-slot="bubble"][data-variant="outline"][data-align="start"]')).toBeTruthy();

  detail.messages[0]!.parts = [{ type: "text", text: ROUTED_REVIEW_INSTRUCTION }];
  view.rerender(transcript());
  expect(screen.getByText("Worked for 8s")).toBeTruthy();
  expect(screen.getByText(slackSummary).closest('[data-slot="bubble"][data-variant="ghost"]')).toBeTruthy();

  detail.turns[0]!.clientRequestId = "req_human_example";
  detail.messages[0]!.parts = [{ type: "text", text: slackInstruction }];
  view.rerender(transcript());
  expect(screen.getByText(slackInstruction)).toBeTruthy();
  expect(screen.getByText("Worked for 8s")).toBeTruthy();
  expect(screen.getByText(slackSummary).closest('[data-slot="bubble"][data-variant="ghost"]')).toBeTruthy();

  detail.turns[0]!.clientRequestId = `req_slack_summary_${"a".repeat(40)}`;
  detail.messages.shift();
  view.rerender(transcript());
  expect(screen.getByText("Worked for 8s")).toBeTruthy();
  expect(screen.getByText(slackSummary).closest('[data-slot="bubble"][data-variant="ghost"]')).toBeTruthy();
});

it("styles only a verified Slack summary reply as a bubble in Web Chat", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(createCanonicalProviderCatalogFixture())));
  const detail = slackAutomationDetail();
  const chat = () => createElement(ChatApp, { messages: projectCanonicalTranscript(detail), sessionId: detail.record.chat.id,
    busy: false, connected: true, conversations: [], onNewChat: vi.fn(), onSwitchConversation: vi.fn(), onSubmit: vi.fn() });
  const view = render(chat());
  await act(async () => undefined);
  expect(screen.getByText(slackSummary).closest(".bg-secondary")).toBeTruthy();

  detail.messages[0]!.parts = [{ type: "text", text: ROUTED_REVIEW_INSTRUCTION }];
  view.rerender(chat());
  expect(screen.getByText(slackSummary).closest(".bg-secondary")).toBeNull();

  detail.turns[0]!.clientRequestId = "req_human_example";
  detail.messages[0]!.parts = [{ type: "text", text: slackInstruction }];
  view.rerender(chat());
  expect(screen.getByText(slackInstruction)).toBeTruthy();
  expect(screen.getByText(slackSummary).closest(".bg-secondary")).toBeNull();

  detail.turns[0]!.clientRequestId = `req_slack_summary_${"a".repeat(40)}`;
  detail.messages.shift();
  view.rerender(chat());
  expect(screen.getByText(slackSummary).closest(".bg-secondary")).toBeNull();
});

it("preserves visible failure and cancellation notices in an automatic Slack turn", () => {
  const detail = slackAutomationDetail();
  const run = detail.runs[0]!;
  const transcript = () => createElement(ConversationTranscript, { turns: canonicalChatPresentation(detail), callbacks: { copyText: vi.fn() } });
  run.status = "failed";
  run.outcome = "failed";
  const view = render(transcript());
  expect(screen.getByText("Agent work failed")).toBeTruthy();
  expect(screen.getByText(/^Worked for /)).toBeTruthy();
  run.status = "aborted";
  run.outcome = "aborted";
  view.rerender(transcript());
  expect(screen.getByText("Agent work stopped")).toBeTruthy();
  expect(screen.getByText(/^Worked for /)).toBeTruthy();
});

it("shows the automatic review failure once without offering a generic retry", () => {
  const detail = slackAutomationDetail();
  const run = detail.runs[0]!;
  detail.messages.splice(1);
  detail.messages[0]!.parts = [{ type: "text", text: ROUTED_REVIEW_INSTRUCTION }];
  run.status = "failed";
  run.outcome = "failed";
  detail.activities.push({
    id: "activity_review_failed", chatId: run.chatId, runId: run.id, type: "run.error",
    error: { code: "run_failed", safeMessage: "Run failed.", retryable: true, recoveryActions: ["retry"] },
    occurredAt: run.updatedAt,
  });
  const transcript = () => createElement(ConversationTranscript, { turns: canonicalChatPresentation(detail), callbacks: { copyText: vi.fn(), performAction: vi.fn() } });
  const webNotice = () => projectCanonicalTranscript(detail).find(message => message.id === `${run.id}:terminal`);
  const failure = "I couldn't finish this Slack PR review. No verdict was posted.";
  const view = render(transcript());
  expect(screen.getByText(failure)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  expect(screen.queryByText(/^Worked for /)).toBeNull();
  expect(webNotice()).toMatchObject({ slackRuleReceipt: { title: "Slack PR review", detail: failure } });

  detail.turns[0]!.clientRequestId = "req_human_example";
  view.rerender(transcript());
  expect(screen.getByText("Agent work failed")).toBeTruthy();
  expect(canonicalChatPresentation(detail)[0]?.final).toMatchObject({
    actions: [{ kind: "retry", label: "Retry", turnId: detail.turns[0]!.id }],
  });
  expect(webNotice()).toMatchObject({ content: "The agent could not finish. Try again." });
  expect(webNotice()?.slackRuleReceipt).toBeUndefined();
});

it.each(["running", "completed"] as const)("omits the saved Slack input for a %s run and preserves the reply", state => {
  const detail = slackAutomationDetail(state);
  const before = JSON.stringify(detail);
  const inputId = detail.messages[0]!.id;
  const outputId = detail.messages[1]!.id;
  const web = projectCanonicalTranscript(detail);
  expect(web.some(message => message.id === inputId)).toBe(false);
  expect(web.find(message => message.id === outputId)?.content).toBe("The release task moved to Done.");
  const [desktop] = canonicalChatPresentation(detail);
  expect(desktop?.user).toBeUndefined();
  expect(desktop?.[state === "completed" ? "final" : "work"]).toEqual(state === "completed"
    ? expect.objectContaining({ id: outputId, markdown: "The release task moved to Done." })
    : expect.arrayContaining([expect.objectContaining({ id: outputId, markdown: "The release task moved to Done." })]));
  expect(JSON.stringify(detail)).toBe(before);
});

it.each([
  ["a human who types the same instruction", (detail: ReturnType<typeof slackAutomationDetail>) => {
    detail.turns[0]!.clientRequestId = "req_human_example";
  }],
  ["a request that merely resembles the protected format", (detail: ReturnType<typeof slackAutomationDetail>) => {
    detail.turns[0]!.clientRequestId += "_example";
  }],
  ["a routine request-shaped ID in an ordinary Chat", (detail: ReturnType<typeof slackAutomationDetail>) => {
    detail.turns[0]!.clientRequestId = `req_routine_fire_${"b".repeat(24)}`;
  }],
  ["an input from a different Chat", (detail: ReturnType<typeof slackAutomationDetail>) => {
    detail.messages[0]!.chatId = "chat_other";
  }],
  ["a message without the matching turn", (detail: ReturnType<typeof slackAutomationDetail>) => {
    detail.messages[0]!.turnId = "cturn_other";
  }],
])("keeps the visible input for %s", (_case, change) => {
  const detail = slackAutomationDetail();
  change(detail);
  expect(projectCanonicalTranscript(detail).find(message => message.id === detail.messages[0]!.id)?.content).toBe(slackInstruction);
  expect(canonicalChatPresentation(detail)[0]?.user?.markdown).toBe(slackInstruction);
});

it("keeps a later human follow-up with identical text in an automatic Slack turn", () => {
  const detail = slackAutomationDetail("running");
  detail.messages.push({ ...detail.messages[0]!, id: "msg_manual_followup", seq: 3 });
  const web = projectCanonicalTranscript(detail).filter(message => message.role === "user");
  expect(web.map(message => message.id)).toEqual(["msg_manual_followup"]);
  expect(canonicalChatPresentation(detail)[0]?.userFollowups?.map(message => message.id)).toEqual(["msg_manual_followup"]);
});

it("omits a protected occurrence in a routine-only Chat even when the schedule history is unavailable", () => {
  const detail = slackAutomationDetail();
  const chatId = `chat_routine_${"c".repeat(32)}`;
  detail.record.chat.id = chatId;
  for (const item of [...detail.messages, ...detail.turns, ...detail.runs]) item.chatId = chatId;
  detail.turns[0]!.clientRequestId = `req_routine_fire_${"b".repeat(24)}_a2`;
  const web = projectCanonicalTranscript(detail);
  expect(web.some(message => message.id === detail.messages[0]!.id)).toBe(false);
  expect(web.find(message => message.id === detail.messages[1]!.id)?.role).toBe("assistant");
  const [desktop] = canonicalChatPresentation(detail);
  expect(desktop?.user).toBeUndefined();
  expect(desktop?.final?.id).toBe(detail.messages[1]!.id);
});

it("keeps an old scheduled input hidden when its original Run aged out", () => {
  const detail = nativeScheduledMessageFixture();
  detail.runs = [];
  const inputId = detail.messages[0]!.id;
  const outputId = detail.messages[1]!.id;
  const web = projectCanonicalTranscript(detail);
  expect(web.some(message => message.id === inputId)).toBe(false);
  expect(web.find(message => message.id === outputId)?.content).toBe("Scheduled result.");
  const [desktop] = canonicalChatPresentation(detail);
  expect(desktop?.user).toBeUndefined();
  expect(desktop?.final?.id).toBe(outputId);
});
