"use client";

import { useState, type ComponentProps } from "react";
import { SignUp } from "@clerk/nextjs";
import { firstTouchSignUpMetadata } from "@/lib/first-touch-attribution";

// Clerk's SignUp props are a union over its routing modes (`path` routing takes
// a `path`, hash routing must not). Omit per member so each mode stays intact.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type AttributedSignUpProps = DistributiveOmit<ComponentProps<typeof SignUp>, "unsafeMetadata">;

/** Clerk sign-up that records the visitor's first touch on the new account (ENG-159). */
export function AttributedSignUp(props: AttributedSignUpProps) {
  const [unsafeMetadata] = useState(firstTouchSignUpMetadata);
  return <SignUp {...props} unsafeMetadata={unsafeMetadata} />;
}
