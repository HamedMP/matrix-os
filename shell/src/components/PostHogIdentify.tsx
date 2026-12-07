"use client";

import { useEffect } from "react";
import { useUser } from "@clerk/nextjs";
import { captureFirstTouch } from "@/lib/first-touch-attribution";
import { identifyPostHogUser, resetPostHogIdentity } from "@/lib/posthog-client";

// Aligns the client-side PostHog person with the Clerk user so shell events,
// gateway server events, and signup-funnel events resolve to one person.
// For a signed-out visitor it also keeps the first touch that brought them,
// which the sign-up widget later hands to Clerk (ENG-159).
export function PostHogIdentify() {
  const { isLoaded, isSignedIn, user } = useUser();

  useEffect(() => {
    if (!isLoaded) return;
    if (isSignedIn && user) {
      identifyPostHogUser(user.id, {
        email: user.primaryEmailAddress?.emailAddress,
        username: user.username ?? undefined,
      });
      return;
    }
    captureFirstTouch();
    resetPostHogIdentity();
  }, [isLoaded, isSignedIn, user]);

  return null;
}
