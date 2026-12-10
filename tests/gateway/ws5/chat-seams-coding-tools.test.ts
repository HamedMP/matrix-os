import { afterEach, expect, it, vi } from "vitest";
import { createCodingHarnessChat } from "./coding-harness-fixture.js";

let h: Awaited<ReturnType<typeof createCodingHarnessChat>> | undefined;
afterEach(async () => { await h?.destroy(); h = undefined; });

// Fault (WS-16 activation): a coding run that used tools settles with a tool-call count of zero.
it("counts the distinct tools a coding harness run started, from the activities its adapter writes", async () => {
  h = await createCodingHarnessChat({
    startThread({ thread, now, nextEventId }) {
      const at = { threadId: thread.id, occurredAt: now().toISOString() };
      return {
        events: [
          { ...at, type: "tool.started", eventId: nextEventId(), toolCallId: "tool_tests", displayName: "Run tests", kind: "command" },
          { ...at, type: "tool.completed", eventId: nextEventId(), toolCallId: "tool_tests", outcome: "success" },
          { ...at, type: "tool.started", eventId: nextEventId(), toolCallId: "tool_edit", displayName: "Edit file", kind: "file_change" },
          { ...at, type: "tool.completed", eventId: nextEventId(), toolCallId: "tool_edit", outcome: "success" },
          { ...at, type: "tool.started", eventId: nextEventId(), toolCallId: "tool_think", displayName: "Thinking", kind: "reasoning" },
          { ...at, type: "thread.completed", eventId: nextEventId(), outcome: "completed" },
        ],
        resumeState: { conversationId: "conversation_tools" },
      };
    },
  });
  const settled = vi.fn();
  h.seams.onRunSettled(settled);
  await h.send("chat_tools", "req_tools_turn", "Fix the failing test");
  await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
  expect(settled.mock.calls[0]![0]).toMatchObject({ chatId: "chat_tools", outcome: "completed", toolCalls: 2 });
});
