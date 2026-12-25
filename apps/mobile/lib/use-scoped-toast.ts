import { useEffect, useMemo, useRef } from "react";

import { dismissToast, showToast } from "@/lib/toast";

/**
 * Toasts for the account and computer that `scope` names. A toast is drawn at
 * the root of the app, so by itself it outlives a sign-out. One of these goes
 * once the scope changes or its component does, and none is shown after that:
 * it can name something private, and its Undo is for that account.
 */
export function useScopedToast(scope: string) {
  const onScreen = useRef<string | null>(null);
  const toast = useRef<number | null>(null);
  useEffect(() => {
    onScreen.current = scope;
    return () => {
      onScreen.current = null;
      if (toast.current !== null) dismissToast(toast.current);
      toast.current = null;
    };
  }, [scope]);

  // The same object while the scope stays.
  return useMemo(() => {
    /** Whether the scope of the render this came from is still the one on screen. */
    const isCurrent = () => onScreen.current === scope;
    return {
      scope,
      isCurrent,
      showToast: (...toShow: Parameters<typeof showToast>) => {
        if (isCurrent()) toast.current = showToast(...toShow);
      },
    };
  }, [scope]);
}
