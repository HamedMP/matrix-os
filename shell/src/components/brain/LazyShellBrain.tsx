"use client";

import dynamic from "next/dynamic";

/** Loaded only when a `__brain__` window opens, so Brain adds nothing to the shell's first load. */
export const LazyShellBrain = dynamic(() => import("./ShellBrain"), { ssr: false });
