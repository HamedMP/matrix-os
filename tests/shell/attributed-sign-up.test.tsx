// @vitest-environment jsdom

import React from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Fault detected: a new account reached the server-side sign-up event with no
// source, because nothing passed the visitor's first touch to Clerk. The
// sign-up widget must hand it over as unsafe metadata, which the sign-up
// webhook copies onto matrix_user_signed_up.

const signUpProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));

vi.mock("@clerk/nextjs", () => ({
  SignUp: (props: Record<string, unknown>) => {
    signUpProps.last = props;
    return null;
  },
}));

import { AttributedSignUp } from "@/components/auth/AttributedSignUp";

describe("AttributedSignUp", () => {
  beforeEach(() => {
    signUpProps.last = null;
    window.localStorage.clear();
    window.history.replaceState({}, "", "/sign-up?utm_source=hn&mx_ref=news.ycombinator.com");
    Object.defineProperty(document, "referrer", { configurable: true, value: "https://matrix-os.com/" });
  });

  it("passes the first touch to Clerk and keeps the redirect targets", () => {
    render(<AttributedSignUp forceRedirectUrl="/next" fallbackRedirectUrl="/next" />);

    expect(signUpProps.last).toMatchObject({
      forceRedirectUrl: "/next",
      fallbackRedirectUrl: "/next",
      unsafeMetadata: {
        first_touch: { utm_source: "hn", referring_domain: "news.ycombinator.com", landing_path: "/sign-up" },
      },
    });
  });
});
