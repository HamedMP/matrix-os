import { act, renderHook } from "@testing-library/react-native";

let mockRelease: (value: string | null) => void = () => undefined;
jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(() => new Promise<string | null>((resolve) => { mockRelease = resolve; })),
  setItem: jest.fn(async () => undefined),
}));

import { useStudioSelection } from "../../lib/studio/selection";

describe("a saved Studio filter that loads late (Greptile #4130)", () => {
  it("never replaces a computer the user picked while it loaded", async () => {
    const { result } = renderHook(() => useStudioSelection("user_1"));
    act(() => { result.current[1]("alice:mac"); });
    await act(async () => { mockRelease("alice:primary"); });
    expect(result.current[0]).toBe("alice:mac");
  });
});
