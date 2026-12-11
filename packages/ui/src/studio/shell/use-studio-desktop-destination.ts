"use client";

import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { studioHost } from "../registry/studio-host.js";

/** Supplies a Desktop destination that outlives the source view and expires with its owner mount. */
export function useStudioDesktopDestination(ownerSessionKey: string | null, enterDesktop: () => boolean) {
  const scope = useMemo(() => ({ ownerSessionKey, enterDesktop }), [ownerSessionKey, enterDesktop]);
  const active = useRef<{ scope: typeof scope; isCurrent: () => boolean } | null>(null);

  useLayoutEffect(() => {
    if (scope.ownerSessionKey === null) return;
    const binding = studioHost.bindDesktopDestination(scope.enterDesktop);
    active.current = { scope, isCurrent: binding.isCurrent };
    return () => {
      if (active.current?.scope === scope) active.current = null;
      binding.release();
    };
  }, [scope]);

  const isCurrentOwner = useCallback(() => active.current?.scope === scope && active.current.isCurrent(), [scope]);
  const showDesktop = useCallback(() => isCurrentOwner() && scope.enterDesktop(), [isCurrentOwner, scope]);
  return { isCurrentOwner, showDesktop };
}
