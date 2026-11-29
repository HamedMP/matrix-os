import { describe, expect, it } from "vitest";
import { AssistantStore } from "../../../../home/apps/docs/src/ui/agent/assistant-store";
import { OWNER, envelope, finalText, scripted, sessionWith } from "./helpers";

/**
 * Two assistant requests where the second adds words inside the first one's
 * pending insertion. Both are written by the assistant, so the engine extends
 * the first insertion instead of starting a new one: the two requests share a
 * revision.
 */
async function secondExtendsFirst() {
  const session = await sessionWith(["The cat sat.", "The dog ran."]);
  const doc = session.document!;
  const [cat, dog] = doc.getView().body.blocks.map((block) => block.id);
  const model = scripted(
    envelope([{ op: "replaceText", blockId: cat, find: "cat sat", replace: "cat quickly sat" }], "Adds an adverb."),
    envelope(
      [
        { op: "replaceText", blockId: cat, find: "quickly sat", replace: "quickly and quietly sat" },
        { op: "replaceText", blockId: dog, find: "dog ran", replace: "dog slowly ran" },
      ],
      "Adds more adverbs.",
    ),
  );
  const store = new AssistantStore({ session, generate: model.generate, getSelection: () => null, log: () => undefined });
  session.onChange((change) => store.documentChanged(change));
  await store.submit("Add an adverb to the cat");
  const [firstCard] = store.getState().cards;
  await store.submit("Add more adverbs");
  expect(finalText(doc)).toContain("The cat quickly and quietly sat.");
  expect(finalText(doc)).toContain("The dog slowly ran.");
  const assistant = () => doc.listRevisions().filter((revision) => revision.author !== OWNER);
  const edits = () => store.getState().cards.filter((card) => card.type === "edit");
  return { doc, store, firstCardId: firstCard!.id, assistant, edits };
}

describe("an assistant request that extends an earlier request's pending insertion", () => {
  it("joins the two into one card, so no card holds another card's change", async () => {
    const { store, edits } = await secondExtendsFirst();
    const cards = edits();
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    if (card.type !== "edit") throw new Error("not an edit card");
    expect(card.summary).toContain("Adds an adverb.");
    expect(card.summary).toContain("Adds more adverbs.");
    expect(store.pending(card.id).length).toBeGreaterThan(0);
  });

  it("Reject all on the joined card takes back both requests and nothing else stays pending", async () => {
    const { doc, store, edits, assistant } = await secondExtendsFirst();
    const card = edits()[0]!;
    store.rejectAll(card.id);
    expect(finalText(doc)).toContain("The cat sat.");
    expect(finalText(doc)).toContain("The dog ran.");
    expect(assistant()).toEqual([]);
    expect(store.view(card.id)).toMatchObject({ status: "rejected", pending: 0 });
  });

  it("one-by-one review on the joined card resolves each listed change on its own", async () => {
    const { doc, store, edits } = await secondExtendsFirst();
    const card = edits()[0]!;
    const changes = store.pendingChanges(card.id);
    expect(changes.map((change) => change.after).sort()).toEqual(["quickly and quietly", "slowly"].sort());
    store.startReview(card.id);
    const current = store.pendingChanges(card.id)[0]!;
    store.resolveCurrent("reject");
    const left = store.pendingChanges(card.id);
    expect(left).toHaveLength(1);
    expect(left[0]!.after).not.toBe(current.after);
    expect(store.view(card.id)).toMatchObject({ status: "proposed", rejected: 1 });
    store.resolveCurrent("accept");
    expect(store.view(card.id)).toMatchObject({ status: "mixed", pending: 0 });
    expect(finalText(doc)).toMatch(current.after === "slowly" ? /The cat quickly and quietly sat\.[\s\S]*The dog ran\./ : /The cat sat\.[\s\S]*The dog slowly ran\./);
  });

  it("keeps a request that touches none of an earlier card's revisions on its own card", async () => {
    const session = await sessionWith(["The cat sat.", "The dog ran."]);
    const doc = session.document!;
    const [cat, dog] = doc.getView().body.blocks.map((block) => block.id);
    const model = scripted(
      envelope([{ op: "replaceText", blockId: cat, find: "cat sat", replace: "cat quickly sat" }]),
      envelope([{ op: "replaceText", blockId: dog, find: "dog ran", replace: "dog slowly ran" }]),
    );
    const store = new AssistantStore({ session, generate: model.generate, getSelection: () => null, log: () => undefined });
    session.onChange((change) => store.documentChanged(change));
    await store.submit("Add an adverb to the cat");
    await store.submit("Add an adverb to the dog");
    const cards = store.getState().cards.filter((card) => card.type === "edit");
    expect(cards).toHaveLength(2);
    store.rejectAll(cards[1]!.id);
    expect(finalText(doc)).toContain("The cat quickly sat.");
    expect(store.view(cards[0]!.id)).toMatchObject({ status: "proposed" });
  });
});
