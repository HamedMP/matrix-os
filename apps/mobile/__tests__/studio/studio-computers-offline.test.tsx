import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "user_1" }) }));
const mockList = jest.fn(async () => [
  { id: "alice:primary", handle: "alice", slot: "primary", label: "Main", kind: "customer", availability: "unavailable", baseUrl: "https://app.matrix-os.com/vm/alice" },
]);
jest.mock("../../lib/client", () => ({
  useMobileClient: () => ({ computers: { list: mockList }, computer: () => ({ studio: { computerSummary: jest.fn() } }) }),
}));

import { useStudioComputers } from "../../lib/studio/use-studio-computers";
import { studioSubtitle } from "../../lib/studio/model";

describe("Studio with every computer offline (Greptile #4130)", () => {
  it("counts listed computers it cannot reach, so it never says there are none", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useStudioComputers(), { wrapper });
    await waitFor(() => expect(result.current.computers).toHaveLength(1));
    expect(result.current.totals.unknown).toBe(1);
    expect(studioSubtitle(result.current.totals)).not.toBe("No computers yet");
    await act(async () => { queryClient.clear(); });
  });
});
