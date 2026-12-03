"use client";

import { useState, type ComponentProps } from "react";
import { SignUp } from "@clerk/nextjs";
import { firstTouchSignUpMetadata } from "@/lib/first-touch-attribution";

type AttributedSignUpProps = Omit<ComponentProps<typeof SignUp>, "unsafeMetadata">;

// Clerk's sign-up widget, carrying the visitor's first touch into the new
// account so the sign-up webhook can attribute it (ENG-159).
export function AttributedSignUp(props: AttributedSignUpProps) {
  const [unsafeMetadata] = useState(firstTouchSignUpMetadata);
  return <SignUp {...props} unsafeMetadata={unsafeMetadata} />;
}
