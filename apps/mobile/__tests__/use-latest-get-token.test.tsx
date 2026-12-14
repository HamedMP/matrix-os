import { renderHook } from "@testing-library/react-native";
import { useLatestGetToken } from "../lib/use-latest-get-token";
import { mockClerkAuth } from "./clerk-auth-test-utils";

const mockAuth = { getToken: jest.fn(async (_options?: { skipCache?: boolean }): Promise<string | null> => "fixture-token-a") };
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => mockClerkAuth(mockAuth) }));

afterEach(() => { mockAuth.getToken.mockReset(); });

it("keeps one getToken for the component's life while Clerk returns a new one every render", async () => {
  const { result, rerender } = renderHook(() => useLatestGetToken());
  const first = result.current;
  rerender({});
  rerender({});
  expect(result.current).toBe(first);

  // It still reaches Clerk's current getter, options included.
  mockAuth.getToken.mockResolvedValueOnce("fixture-token-b");
  await expect(first({ skipCache: true })).resolves.toBe("fixture-token-b");
  expect(mockAuth.getToken).toHaveBeenCalledWith({ skipCache: true });
});
