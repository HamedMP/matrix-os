import { act, renderHook } from "@testing-library/react-native";

const mockStore = new Map<string, string>();
let mockRelease: (() => void) | null = null;
jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn((key: string) => new Promise((resolve) => { mockRelease = () => resolve(mockStore.get(key) ?? null); })),
  setItem: jest.fn(async (key: string, value: string) => { mockStore.set(key, value); }),
}));

import { toggled, useSessionPrefs } from "../../lib/studio/session-prefs";

describe("session preferences load (Greptile #4131)", () => {
  it("keeps an edit made while the stored preferences are still loading", async () => {
    mockStore.set("matrix.studio.session-prefs.u", JSON.stringify({ pinned: ["a:primary/old"], archived: [] }));
    const { result } = renderHook(() => useSessionPrefs("u"));
    act(() => result.current.update((current) => ({ ...current, archived: toggled(current.archived, "a:primary/new", true) })));
    await act(async () => { mockRelease?.(); });
    expect(result.current.prefs.archived.has("a:primary/new")).toBe(true);
    expect(result.current.prefs.pinned.has("a:primary/old")).toBe(true);
    expect(JSON.parse(mockStore.get("matrix.studio.session-prefs.u") ?? "{}")).toEqual({ pinned: ["a:primary/old"], archived: ["a:primary/new"] });
  });
});
