"use client";

import { useEffect, type RefObject } from "react";
import { ShellFileAuthority } from "@/components/file-browser/ShellFileAuthority";

/** Keeps the signed-in owner's file authority (the one Files and Preview use) in `target` for host callbacks. */
export function WebFileAuthorityRef({ target }: { target: RefObject<string | null> }) {
  return <ShellFileAuthority>{(identity) => <Bind identity={identity} target={target} />}</ShellFileAuthority>;
}

function Bind({ identity, target }: { identity: string; target: RefObject<string | null> }) {
  useEffect(() => {
    target.current = identity;
    return () => { if (target.current === identity) target.current = null; };
  }, [identity, target]);
  return null;
}
