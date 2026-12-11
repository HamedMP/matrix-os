import { describe, expect, it, vi } from "vitest";
import { createStudioSpacesExport } from "./export-spaces";

const spaces = { version: 1, spaces: [{ id: "us_42", computer: "this-mac", name: "Previous release queue", color: "blue" }],
  members: { "this-mac|local:t7": "us_42" }, colors: {}, names: {} };
const pin = { kind: "studio-scope", params: { scope: "space", scopeId: "us_42", pinned: true } };
const spacesKey = "studio-next:sidebar.spaces.v1";
const workspaceKey = "studio-next:workspace.v1";

function profile(raw = JSON.stringify(spaces)) {
  const values = new Map([[spacesKey, raw], [workspaceKey, JSON.stringify({ tabs: [
    { ...pin, id: "space:us_42", computer: "this-mac", title: "Older tab title", params: { ...pin.params, ignored: "unrelated" } },
    { kind: "chat", title: "A private chat" },
    { kind: "studio-scope", params: { scope: "space", scopeId: "us_43", pinned: false } },
  ] })], ["studio-next:unrelated", "private"]]);
  return { values, storage: { getItem: vi.fn((key: string) => values.get(key) ?? null), setItem: vi.fn(), removeItem: vi.fn() } };
}

describe("Studio Next Space export", () => {
  it("exports Space data and only pinned Space references from the workspace", () => {
    const { values, storage } = profile();
    const before = [...values];
    expect(JSON.parse(createStudioSpacesExport(storage)!)).toEqual({
      format: "matrix-studio-next-spaces", version: 1, spaces, workspace: { tabs: [pin] },
    });
    expect(storage.getItem.mock.calls).toEqual([[spacesKey], [workspaceKey]]);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
    expect([...values]).toEqual(before);
  });

  it.each(["invalid JSON", JSON.stringify({ version: 2, spaces: [] }), " ".repeat(256 * 1024 + 1)])(
    "refuses an unreadable or oversized Space document", (raw) => {
      const { storage } = profile(raw);
      expect(createStudioSpacesExport(storage)).toBeNull();
      expect(storage.removeItem).not.toHaveBeenCalled();
    },
  );
});
