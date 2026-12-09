import { describe, expect, it } from "vitest";
import { allowFraming } from "./framing";

describe("allowFraming", () => {
  it("drops X-Frame-Options and only the frame-ancestors directive", () => {
    expect(allowFraming({
      "X-Frame-Options": ["SAMEORIGIN"],
      "Content-Security-Policy": ["default-src 'self'; frame-ancestors 'none'; img-src *"],
      "Set-Cookie": ["a=b"],
    })).toEqual({
      "Content-Security-Policy": ["default-src 'self'; img-src *"],
      "Set-Cookie": ["a=b"],
    });
  });
  it("removes a CSP header that only had frame-ancestors", () => {
    expect(allowFraming({ "content-security-policy": ["frame-ancestors 'self'"] })).toEqual({});
  });
});
