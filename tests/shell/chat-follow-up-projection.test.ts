import { describe, expect, it } from "vitest";
import { projectChatMessageResponse, splitChatFollowUp, type CanonicalChatDetailResponse, type CanonicalChatMessage } from "@matrix-os/contracts";
import { projectCanonicalTranscript } from "../../shell/src/lib/canonical-chat-terminal-notices.js";
import { canonicalChatPresentation } from "../../desktop/src/renderer/src/features/chat/canonical-chat-presentation.js";
import { buildTranscript } from "../../apps/mobile/lib/canonical-chat-transcript.js";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat.js";

const reply = "The preview is ready.";
const draft = "验证预览。\n记录结果。";

function fixture() {
  const { snapshot } = createCanonicalChatFixture("completed");
  const run = snapshot.runs[0]!;
  const answer: CanonicalChatMessage = {
    id: "msg_answer", chatId: snapshot.chat.id, seq: 2, role: "assistant", state: "committed",
    turnId: run.turnId, runId: run.id, createdAt: run.updatedAt,
    parts: [{ type: "text", text: reply }, { type: "follow_up_suggestion", text: draft }],
  };
  const detail = {
    ...snapshot,
    record: { chat: snapshot.chat },
    messages: [...snapshot.messages, answer],
  } as CanonicalChatDetailResponse;
  return { detail, answer };
}

describe("Chat follow-up presentation", () => {
  it("uses the current committed recommendation and keeps it out of reply and copy text", () => {
    const { detail, answer } = fixture();
    const capable = projectChatMessageResponse(detail, "2", "1", "1", "1", "1", "1", "1");
    expect(projectCanonicalTranscript(capable).find(message => message.id === answer.id)).toMatchObject({
      content: reply, suggestedFollowUp: draft,
    });
    expect(canonicalChatPresentation(capable).at(-1)?.final).toMatchObject({
      markdown: reply, copyText: reply,
    });
  });

  it("sends only normal reply parts to a client without follow-up support", () => {
    const { detail, answer } = fixture();
    const legacy = projectChatMessageResponse(detail, "2", "1", "1", "1", "1", "1");
    expect(legacy.messages.at(-1)?.parts).toEqual([{ type: "text", text: reply }]);
    expect(buildTranscript(legacy).find(message => message.id === answer.id)?.text).toBe(reply);
    expect(projectCanonicalTranscript(legacy).some(message => message.suggestedFollowUp !== undefined)).toBe(false);
  });

  it("does not recycle a reply after the conversation advances", () => {
    const { detail, answer } = fixture();
    detail.messages.push({
      ...answer, id: "msg_next", seq: answer.seq + 1, role: "user", runId: undefined,
      parts: [{ type: "text", text: "I sent something else." }],
    });
    expect(projectCanonicalTranscript(detail).some(message => message.suggestedFollowUp !== undefined)).toBe(false);
  });

  it.each(["[1]", '"  "', JSON.stringify("x".repeat(361)), '"/shortcut"', 'invalid JSON'])(
    "drops the internal envelope with rejected draft %s",
    payload => expect(splitChatFollowUp(`${reply}\n\n<!-- matrix-chat-follow-up: ${payload} -->`)).toEqual({ text: reply }),
  );

  it("reads JSON escapes before inserting the draft", () => {
    expect(splitChatFollowUp(`${reply}\n\n<!-- matrix-chat-follow-up: ${JSON.stringify(draft)} -->`))
      .toEqual({ text: reply, suggestion: draft });
  });
});
