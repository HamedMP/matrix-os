import { useAuth } from "@clerk/clerk-expo";
import { useCallback, useLayoutEffect, useRef } from "react";

export type ClerkGetToken = ReturnType<typeof useAuth>["getToken"];

/**
 * Clerk's `getToken` as one function for the component's whole life, calling
 * the latest getter Clerk handed out.
 *
 * `useAuth()` from @clerk/clerk-expo returns a new `getToken` on every render:
 * it wraps clerk-react's getter in an arrow function that caches the session
 * token. An effect, memo or callback that lists it as a dependency runs again
 * after every render, and one that fetches and then sets state loops. Use this
 * one wherever `getToken` would be a dependency, built into a client or handed
 * to a child.
 */
export function useLatestGetToken(): ClerkGetToken {
  const { getToken } = useAuth();
  const latest = useRef(getToken);
  useLayoutEffect(() => {
    latest.current = getToken;
  }, [getToken]);
  return useCallback<ClerkGetToken>((options) => latest.current(options), []);
}
