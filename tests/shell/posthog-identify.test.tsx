// @vitest-environment jsdom

import React from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clerkState = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true as boolean,
  user: {
    id: "user_2abcDEF",
    username: "neo" as string | null,
    primaryEmailAddress: { emailAddress: "neo@example.com" } as { emailAddress: string } | null,
  } as {
    id: string;
    username: string | null;
    primaryEmailAddress: { emailAddress: string } | null;
  } | null,
}));

vi.mock("@clerk/nextjs", () => ({
  useUser: () => ({
    isLoaded: clerkState.isLoaded,
    isSignedIn: clerkState.isSignedIn,
    user: clerkState.user,
  }),
}));

const posthogClientMock = vi.hoisted(() => ({
  identifyPostHogUser: vi.fn(),
  resetPostHogIdentity: vi.fn(),
}));

vi.mock("@/lib/posthog-client", () => posthogClientMock);

const firstTouchMock = vi.hoisted(() => ({ captureFirstTouch: vi.fn() }));

vi.mock("@/lib/first-touch-attribution", () => firstTouchMock);

import { PostHogIdentify } from "@/components/PostHogIdentify";

describe("PostHogIdentify", () => {
  beforeEach(() => {
    posthogClientMock.identifyPostHogUser.mockReset();
    posthogClientMock.resetPostHogIdentity.mockReset();
    firstTouchMock.captureFirstTouch.mockReset();
    clerkState.isLoaded = true;
    clerkState.isSignedIn = true;
    clerkState.user = {
      id: "user_2abcDEF",
      username: "neo",
      primaryEmailAddress: { emailAddress: "neo@example.com" },
    };
  });

  it("identifies the signed-in Clerk user with email and username", () => {
    render(<PostHogIdentify />);

    expect(posthogClientMock.identifyPostHogUser).toHaveBeenCalledTimes(1);
    expect(posthogClientMock.identifyPostHogUser).toHaveBeenCalledWith("user_2abcDEF", {
      email: "neo@example.com",
      username: "neo",
    });
    expect(posthogClientMock.resetPostHogIdentity).not.toHaveBeenCalled();
  });

  it("resets identity when the visitor is signed out", () => {
    clerkState.isSignedIn = false;
    clerkState.user = null;

    render(<PostHogIdentify />);

    expect(posthogClientMock.identifyPostHogUser).not.toHaveBeenCalled();
    expect(posthogClientMock.resetPostHogIdentity).toHaveBeenCalledTimes(1);
  });

  // Fault detected: a signed-out visitor landing on any page other than
  // /sign-up (the proxy sends them to /sign-in first) lost the campaign that
  // brought them, so their new account had no first-touch source.
  it("records the first touch for a signed-out visitor on any page", () => {
    clerkState.isSignedIn = false;
    clerkState.user = null;

    render(<PostHogIdentify />);

    expect(firstTouchMock.captureFirstTouch).toHaveBeenCalledTimes(1);
  });

  it("does not record a first touch for a signed-in user", () => {
    render(<PostHogIdentify />);

    expect(firstTouchMock.captureFirstTouch).not.toHaveBeenCalled();
  });

  it("does nothing while Clerk is still loading", () => {
    clerkState.isLoaded = false;

    render(<PostHogIdentify />);

    expect(posthogClientMock.identifyPostHogUser).not.toHaveBeenCalled();
    expect(posthogClientMock.resetPostHogIdentity).not.toHaveBeenCalled();
  });

  it("renders nothing", () => {
    const { container } = render(<PostHogIdentify />);
    expect(container.innerHTML).toBe("");
  });
});
