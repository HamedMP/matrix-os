import { TimeLimitError, withTimeLimit } from "../lib/time-limit";

describe("withTimeLimit", () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it("gives up on work that never ends", async () => {
    const limited = withTimeLimit(new Promise(() => undefined), 1_000);
    const outcome = expect(limited).rejects.toBeInstanceOf(TimeLimitError);
    await jest.advanceTimersByTimeAsync(1_000);
    await outcome;
  });

  it("passes on what the work returns or throws, and leaves no timer behind", async () => {
    await expect(withTimeLimit(Promise.resolve("token"), 1_000)).resolves.toBe("token");
    await expect(withTimeLimit(Promise.reject(new TypeError("offline")), 1_000)).rejects.toBeInstanceOf(TypeError);
    expect(jest.getTimerCount()).toBe(0);
  });
});
