jest.mock("../../lib/client", () => ({ useMobileClient: () => ({}) }));
import { summaryFailingSince } from "../../lib/studio/use-studio-computers";

describe("when a computer's failure streak began (Greptile #4131)", () => {
  it("is one interval after the last success", () => {
    expect(summaryFailingSince({ isError: true, dataUpdatedAt: 10_000, errorUpdatedAt: 30_000, errorUpdateCount: 4 }, 5_000)).toBe(15_000);
  });
  it("for a computer that never answered, dates from its first failure, not the latest inventory refresh", () => {
    // Three failed cycles, the last at 20 s: the streak began at 10 s and keeps that start.
    expect(summaryFailingSince({ isError: true, dataUpdatedAt: 0, errorUpdatedAt: 20_000, errorUpdateCount: 3 }, 5_000)).toBe(10_000);
    expect(summaryFailingSince({ isError: true, dataUpdatedAt: 0, errorUpdatedAt: 25_000, errorUpdateCount: 4 }, 5_000)).toBe(10_000);
  });
  it("is null while the summary answers", () => {
    expect(summaryFailingSince({ isError: false, dataUpdatedAt: 10_000, errorUpdatedAt: 0, errorUpdateCount: 0 }, 5_000)).toBeNull();
  });
});
