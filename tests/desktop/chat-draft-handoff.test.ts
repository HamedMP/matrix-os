import { beforeEach, describe, expect, it } from "vitest";
import { useRetainedComposerDrafts } from "@desktop/renderer/src/features/chat/retained-composer-drafts";
import { handOffNewChatDraft, seedNewChatDraft } from "@desktop/renderer/src/features/chat/use-chat-composer-drafts";

const draft = () => useRetainedComposerDrafts.getState().drafts["new:global"]?.text;

describe("handing the Matrix agent's message to Chat (Electron)", () => {
  beforeEach(() => { useRetainedComposerDrafts.setState({ identity: null, drafts: {} } as never); });

  it("keeps both messages when a second hand-off arrives before the first was sent", () => {
    handOffNewChatDraft("first thought");
    handOffNewChatDraft("second thought");
    expect(draft()).toBe("first thought\n\nsecond thought");
  });

  it("never lets a later suggestion swap out a handed-off message", () => {
    handOffNewChatDraft("my own words");
    seedNewChatDraft("List my GitHub repos.");
    expect(draft()).toContain("my own words");
  });
});
