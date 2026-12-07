// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  captureFirstTouch,
  firstTouchSignUpMetadata,
} from "../../shell/src/lib/first-touch-attribution.js";

// Fault detected: most new accounts reached PostHog with no usable source.
// Visitors who declined cookies on matrix-os.com were first tracked on
// app.matrix-os.com with our own site as the referrer, so the campaign and the
// real referrer were lost, and the server-side sign-up event never carried a
// source at all. The first touch must survive the site-to-app hop and travel
// with the new Clerk account.

function visit(path: string, referrer = ""): void {
  window.history.replaceState({}, "", path);
  Object.defineProperty(document, "referrer", { configurable: true, value: referrer });
}

describe("first-touch attribution", () => {
  beforeEach(() => {
    window.localStorage.clear();
    visit("/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    visit("/");
  });

  it("records the campaign and external referrer of the first app visit", () => {
    visit("/?utm_source=reddit&utm_medium=cpc&utm_campaign=agent-computer&rdt_cid=click-1&email=nope", "https://www.google.com/search?q=matrix");

    expect(captureFirstTouch()).toEqual({
      utm_source: "reddit",
      utm_medium: "cpc",
      utm_campaign: "agent-computer",
      rdt_cid: "click-1",
      referring_domain: "www.google.com",
      landing_path: "/",
    });
  });

  it("uses the referring domain the marketing site forwards instead of our own site", () => {
    visit("/sign-up?utm_source=hn&mx_ref=news.ycombinator.com", "https://matrix-os.com/pricing");

    expect(captureFirstTouch()).toEqual({
      utm_source: "hn",
      referring_domain: "news.ycombinator.com",
      landing_path: "/sign-up",
    });
  });

  it.each([
    "https://matrix-os.com/",
    "https://app.matrix-os.com/sign-in",
    "https://metal-preview.matrix-os.com/",
  ])("does not count our own domain %s as a referrer", (referrer) => {
    visit("/sign-up", referrer);

    expect(captureFirstTouch()).toEqual({ landing_path: "/sign-up" });
  });

  it.each([
    "evil.example/path",
    "javascript:alert(1)",
    "app.matrix-os.com",
    "matrix-os.com",
    `${"a".repeat(250)}.com`,
    "no_underscores.example",
  ])("ignores an invalid or self forwarded referrer %s", (forwarded) => {
    visit(`/sign-up?mx_ref=${encodeURIComponent(forwarded)}`);

    expect(captureFirstTouch()).toEqual({ landing_path: "/sign-up" });
  });

  it("reads the campaign from the return address when sign-in redirected the visitor", () => {
    const original = `${window.location.origin}/?utm_source=hn&mx_ref=news.ycombinator.com`;
    visit(`/sign-in?redirect_url=${encodeURIComponent(original)}`, "https://matrix-os.com/");

    expect(captureFirstTouch()).toEqual({
      utm_source: "hn",
      referring_domain: "news.ycombinator.com",
      landing_path: "/",
    });
  });

  it("records the page a signed-out visitor opened, not the sign-in redirect", () => {
    visit(`/sign-in?redirect_url=${encodeURIComponent(`${window.location.origin}/shared/app/abc`)}`, "https://www.google.com/");

    expect(captureFirstTouch()).toEqual({
      referring_domain: "www.google.com",
      landing_path: "/shared/app/abc",
    });
  });

  it("ignores campaign tags in a return address on another origin", () => {
    const foreign = "https://evil.example/?utm_source=spoof&mx_ref=spoof.example";
    visit(`/sign-in?redirect_url=${encodeURIComponent(foreign)}`);

    expect(captureFirstTouch()).toEqual({ landing_path: "/sign-in" });
  });

  it("keeps the first touch when a later visit brings another campaign", () => {
    visit("/?utm_source=reddit", "https://www.reddit.com/");
    captureFirstTouch();
    visit("/sign-up?utm_source=google&mx_ref=www.google.com");

    expect(captureFirstTouch()).toEqual({
      utm_source: "reddit",
      referring_domain: "www.reddit.com",
      landing_path: "/",
    });
  });

  it("bounds stored values that were tampered with", () => {
    window.localStorage.setItem("matrix_first_touch_v1", JSON.stringify({
      utm_source: "x".repeat(1000),
      referring_domain: "not a domain",
      landing_path: "/ok",
      email: "leak@example.com",
    }));

    expect(captureFirstTouch()).toEqual({ utm_source: "x".repeat(256), landing_path: "/ok" });
  });

  it("still returns the first touch when storage is unavailable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("SecurityError"); });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    visit("/?utm_source=x", "https://t.co/abc");

    expect(captureFirstTouch()).toEqual({ utm_source: "x", referring_domain: "t.co", landing_path: "/" });
  });

  it("gives Clerk the first touch as sign-up metadata", () => {
    visit("/sign-up?utm_source=hn&mx_ref=news.ycombinator.com");

    expect(firstTouchSignUpMetadata()).toEqual({
      first_touch: { utm_source: "hn", referring_domain: "news.ycombinator.com", landing_path: "/sign-up" },
    });
  });
});
