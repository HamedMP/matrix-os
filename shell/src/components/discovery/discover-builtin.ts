"use client";

import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";
import { DiscoverWindow } from "./DiscoverWindow";

/** `__discover__` in Web Desktop and Web Canvas through WS-9's built-in registry (imported by builtin-surface-mounts.ts). */
registerBuiltinSurface("__discover__", DiscoverWindow);
