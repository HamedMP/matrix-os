"use client";

import { registerBuiltinSurface, type BuiltinSurfaceProps } from "../desktop/ws9-builtins";
import { LazyShellBrain } from "./LazyShellBrain";

/** The `__brain__` window in Web Desktop and Web Canvas. Brain owns no window chrome. */
function BrainWindow(_props: BuiltinSurfaceProps) {
  return <LazyShellBrain />;
}

registerBuiltinSurface("__brain__", BrainWindow);
