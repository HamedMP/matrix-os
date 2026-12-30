import { describe, expect, it } from "vitest";
import { AssistantStore } from "../../../../home/apps/docs/src/ui/agent/assistant-store";
import { envelope, scripted, sessionWith } from "./helpers";

describe("the pinned Ask about this selection", () => {
  // Fault: after an edit moves the pinned words, later questions ask about different text.
  it("is dropped with a note when an edit moves its words, and kept while they stay", async () => {
    const session = await sessionWith(["The cat sat on the mat."]);
    const doc = session.document!;
    const [block] = doc.getView().body.blocks.map((entry) => entry.id);
    const model = scripted(
      "It is about a cat.",
      envelope([{ op: "replaceText", blockId: block, find: "The cat", replace: "A big grey cat" }], "Longer subject."),
      "Unused.",
    );
    const store = new AssistantStore({ session, generate: model.generate, getSelection: () => null, log: () => undefined });
    session.onChange((change) => store.documentChanged(change));
    store.setAskContext({ label: "Ask about “cat”", selection: { start: { blockId: block!, offset: 4 }, end: { blockId: block!, offset: 7 } } });
    expect(store.getState().askContext?.quote).toBe("cat");

    await store.ask("What is this?");
    expect(store.getState().askContext).not.toBeNull();

    store.setMode("edit");
    await store.submit("Make the subject longer");
    await store.ask("And now?");
    expect(store.getState().askContext).toBeNull();
    expect(store.getState().messages.some((message) => message.text.includes("pinned text changed"))).toBe(true);
  });
});
