import { expect, test } from "vitest";
import { changeDraft, draftSpace, projectHost, type DraftPlaces, type LibraryChatDraft } from "./draft.js";

function fixture() {
  const draft: LibraryChatDraft = {
    id: "draft", text: "Keep this", attachments: ["snippet"],
    placement: { computerId: "main", projectId: "matrix", spaceId: "design", checkoutId: "root", pendingCheckout: "try" },
  };
  const places: DraftPlaces = {
    computers: [{ id: "main", label: "Main computer" }, { id: "local", label: "This computer" }, { id: "build", label: "Build server" }],
    projects: [
      { id: "matrix", label: "matrix-os", computerIds: ["main", "local"] },
      { id: "discovery", label: "Discovery", computerIds: ["local", "build"] },
    ],
    spaces: [
      { id: "release", label: "Release day", chatIds: ["draft"] },
      { id: "design", label: "Design review", chatIds: ["draft"] },
      { id: "writing", label: "Writing" },
    ],
  };
  return { draft, places };
}

test("switching projects chooses a compatible computer and keeps the message and snippets", () => {
  const { draft, places } = fixture();
  expect(projectHost(places, "matrix", "main")).toBe("main");
  expect(projectHost(places, "discovery", "main")).toBe("local");
  const changed = changeDraft(places, draft, { projectId: "discovery" });
  expect(changed.placement).toEqual({ computerId: "local", projectId: "discovery", spaceId: "design" });
  expect(changed.text).toBe("Keep this");
  expect(changed.attachments).toEqual(["snippet"]);
  expect(changeDraft(places, changed, { computerId: "main" })).toBe(changed);
  expect(changeDraft(places, changed, { computerId: "build" }).placement.computerId).toBe("build");
});

test("changing Space follows the chat, preserves unrelated memberships and keeps the checkout", () => {
  const { draft, places } = fixture();
  expect(draftSpace(places, draft, "design")).toBe("design");
  const result = changeDraft(places, draft, { spaceId: "writing" });
  expect(draftSpace(places, result, "design")).toBe("writing");
  expect(result.placement.pendingCheckout).toBe("try");
  expect(result.placement.checkoutId).toBe("root");
  expect(result.spaceChanges).toEqual({ removed: ["design"], added: ["writing"] });
  expect(draftSpace(places, result, "release")).toBe("release");
});

test("opting out of the only Space leaves the draft reachable on its computer", () => {
  const { draft, places } = fixture();
  const onlySpace = { ...places, spaces: places.spaces.slice(1) };
  const result = changeDraft(onlySpace, draft, { spaceId: null });
  expect(draftSpace(onlySpace, result, "design")).toBeNull();
  expect(result.placement).toMatchObject({ spaceId: null, computerId: "main" });
  expect(result.spaceChanges).toEqual({ removed: ["design"], added: [] });
});

test("placement controls leave a conversation alone after the first send", () => {
  const { draft, places } = fixture();
  const sent = { ...draft, chatId: "live-chat" };
  expect(changeDraft(places, sent, { projectId: "discovery" })).toBe(sent);
  expect(changeDraft(places, sent, { spaceId: "writing" })).toBe(sent);
});
