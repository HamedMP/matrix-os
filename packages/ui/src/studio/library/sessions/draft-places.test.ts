import { expect, test } from "vitest";
import { draftPlacesFromLibrary, type DraftLibraryPlaces } from "./draft-places.js";

test("the chat draft offers linked checkouts and only routable computers", () => {
  const scopes: DraftLibraryPlaces = {
    Computers: [
      { key: "all", scope: { kind: "all", id: "all" }, label: "All computers" },
      { key: "main", scope: { kind: "computer", id: "main" }, label: "Main computer", computer: { kind: "matrix", connection: "connected" } },
      { key: "local", scope: { kind: "computer", id: "local" }, label: "This computer", computer: { kind: "local", connection: "connected" } },
    ],
    Projects: [
      { key: "main-matrix", scope: { kind: "project", id: "matrix", computerId: "main" }, label: "matrix-os" },
      { key: "local-matrix", scope: { kind: "project", id: "matrix", computerId: "local" }, label: "matrix-os" },
    ],
    Spaces: [{ key: "design", scope: { kind: "space", id: "user:design" }, label: "Design review" }],
  };
  const places = draftPlacesFromLibrary(scopes, { canChatOnComputer: id => id === "main", spaceMembers: id => [`chat-for-${id}`] });
  expect(places.computers.map(({ id, unavailable }) => ({ id, unavailable }))).toEqual([
    { id: "main", unavailable: false }, { id: "local", unavailable: true },
  ]);
  expect(places.projects).toEqual([{ id: "matrix", label: "matrix-os", computerIds: ["main", "local"] }]);
  expect(places.spaces).toEqual([{ id: "user:design", label: "Design review", chatIds: ["chat-for-user:design"] }]);
});
