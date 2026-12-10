import { describe, expect, it } from "vitest";
import { isDevServer, restoreUrls } from "./model";

describe("preview model", () => {
  it("calls local addresses a dev server", () => {
    expect(isDevServer("http://localhost:5173/recipes")).toBe(true);
    expect(isDevServer("http://127.0.0.1:3000/")).toBe(true);
    expect(isDevServer("https://example.com/")).toBe(false);
    expect(isDevServer("not a url")).toBe(false);
  });

  it("restores only http(s) addresses for valid computer slots", () => {
    expect(restoreUrls({ primary: "http://localhost:5173/", "owned-1": "javascript:alert(1)", "Bad Slot": "http://x/" }))
      .toEqual({ primary: "http://localhost:5173/" });
    expect(restoreUrls(["http://x/"])).toEqual({});
    expect(restoreUrls(null)).toEqual({});
  });
});
