import { useEffect } from "react";
import { toast } from "sonner";
import { invoke, onEvent } from "../../lib/operator";

/**
 * t22n P2: main reports that the computer keeps refusing a sign-in the platform still accepts. Say so and offer
 * 'Sign in again', which drops the credential (the profile stays, so signing in is one click). Mount while signed in.
 */
export function useSessionRejectedNotice(): void {
  useEffect(() => onEvent("auth:session-rejected", () => {
    toast("Your computer didn't accept this sign-in.", {
      id: "auth-session-rejected",
      action: {
        label: "Sign in again",
        onClick: () => {
          void invoke("auth:reauthenticate", {}).catch((error: unknown) => {
            console.warn("[auth] sign in again failed:", error instanceof Error ? error.name : "UnknownError");
          });
        },
      },
    });
  }), []);
}
